import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const [, phase = "cases", ...args] = process.argv.slice(2);
assert(["cases", "--before-restart", "--after-restart"].includes(phase) && args.length === 0,
  "Usage: npm run test:live -- delivery [cases|--before-restart|--after-restart]");
const scratch = await requireScratch();
const { bb, root } = scratch;
const statePath = join(root, "delivery-restart.json");
const pi = join(root, "bin", "pi");
const extension = join(root, "home", ".pi", "agent", "extensions", "tavern-delivery.ts");

type Thread = { id: string; projectId: string; status: string; parentThreadId: string | null };
type Trace = { type: string; threadId: string; status?: string; requestId?: string; attemptNumber?: number };
type Timeline = { rows: { kind: string; role?: string; text?: string; operationKind?: string; title?: string; status?: string }[] };
type Run = { repo: string; projectId: string; labDir?: string; questId?: string; a?: Thread; b?: Thread; worker?: Thread };

async function rpc<T>(method: string, input: unknown = null): Promise<T> {
  const path = join(root, "delivery-input.json");
  writeFileSync(path, JSON.stringify(input), { mode: 0o600 });
  try {
    return JSON.parse(await bb("plugin", "rpc", "call", labId, `delivery.${method}`, "--json", "--input-file", path));
  } finally {
    rmSync(path);
  }
}

async function until<T>(label: string, check: () => Promise<T | undefined>, ms = 25_000): Promise<T> {
  const deadline = Date.now() + ms;
  do {
    const result = await check();
    if (result !== undefined) return result;
    await setTimeout(200);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

async function cleanup(run: Run) {
  await bb("project", "delete", run.projectId, "--yes", "--json");
  if (run.labDir) await removeLab(scratch, run.labDir);
  for (const path of [run.repo, statePath, extension, pi]) rmSync(path, { force: true, recursive: path === run.repo });
}

async function show(id: string): Promise<Thread> {
  return JSON.parse(await bb("thread", "show", id, "--json")).thread;
}
async function settled(id: string, status = "idle") {
  return until(`${id} reaches ${status}`, async () => {
    const thread = await show(id);
    return thread.status === status ? thread : undefined;
  });
}
const timeline = (id: string) => rpc<Timeline>("timeline", id);
const trace = (threadId: string) => rpc<Trace[]>("trace").then((rows) => rows.filter((row) => row.threadId === threadId));
const userPackets = async (threadId: string, marker: string) => (await timeline(threadId)).rows
  .filter((row) => row.kind === "conversation" && row.role === "user" && row.text?.endsWith(`\n\n${marker}`))
  .map((row) => row.text!);
const row = (id: string) => rpc<{ state: string } | null>("row", id);
async function enqueue(run: Run, id: string, notBefore = Date.now()) {
  assert.equal(await rpc("enqueue", { questId: run.questId, id, notBefore }), true);
}
async function expectDelivery(threadId: string, id: string) {
  await until(`${id} to be sent`, async () => (await row(id))?.state === "sent" ? true : undefined);
  const packet = await until(`${id} in the thread timeline`, async () => {
    const packets = await userPackets(threadId, id);
    assert(packets.length <= 1, `Duplicate delivery: ${id}`);
    return packets[0];
  });
  assert(packet.startsWith("Tavern quest ") && packet.split("\n")[0]!.includes("lab_ledger"));
  assert(Buffer.byteLength(packet) <= 2_000);
  return packet;
}

async function prepare(): Promise<Run> {
  await assertLabAbsent(scratch);
  assert(!existsSync(statePath) && !existsSync(pi) && !existsSync(extension), "Scratch delivery fixture is already staged");
  const piPath = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
  symlinkSync(piPath, pi);
  mkdirSync(join(extension, ".."), { recursive: true });
  cpSync(join(liveDir, "fixture-pi.ts.fixture"), extension);
  const repo = mkdtempSync(join(root, "delivery-repo-"));
  let run: Run | undefined;
  try {
    execFileSync("git", ["init", "-q", repo], { env: { PATH: process.env.PATH, HOME: join(root, "home") } });
    const project = JSON.parse(await bb("project", "create", "--name", "Tavern Lab Delivery", "--root", repo, "--json"));
    assert(typeof project.id === "string", "No scratch project ID");
    run = { repo, projectId: project.id };
    run.labDir = stageLab(root, run.projectId, "delivery");
    await bb("plugin", "install", run.labDir, "--yes");
    const lab = (await scratch.list()).find(({ id }) => id === labId);
    assert(lab?.enabled && lab.status === "running", `Lab did not load: ${lab?.statusDetail ?? lab?.status ?? "not installed"}`);
    async function spawn(name: string, parent?: string): Promise<Thread> {
      const thread = JSON.parse(await bb("thread", "spawn", "--project", project.id, "--environment", repo,
        "--provider", "pi", "--model", "delivery-fixture/offline", "--permission-mode", "full", "--title", name,
        "--prompt", "fixture seed", "--json", ...(parent ? ["--parent-thread", parent, "--parent-notifications", "off"] : [])));
      assert.equal(thread.projectId, project.id);
      await settled(thread.id);
      return thread;
    }
    run.a = await spawn("Delivery A");
    run.b = await spawn("Delivery B");
    run.worker = await spawn("Delivery worker", run.a.id);
    run.questId = await rpc("setup", { threadId: run.a.id, workerId: run.worker.id });
    return run;
  } catch (error) {
    if (run) await cleanup(run);
    else for (const path of [repo, extension, pi]) rmSync(path, { force: true, recursive: path === repo });
    throw error;
  }
}

async function cases(run: Run) {
  const { repo, a, b, worker, questId } = run;
  assert(a && b && worker && questId);
  const sent = await rpc<{ ok: boolean; delivery: string; messageSequence: number | null }>("send", { threadId: a.id, text: "fixture send receipt" });
  assert(sent.ok && sent.delivery === "sent");
  console.log("SDK sent receipt:", JSON.stringify(sent));
  await settled(a.id);

  let due = Date.now() + 9_000;
  await enqueue(run, "reload wake", due);
  await bb("plugin", "reload", labId);
  assert(Date.now() < due && (await row("reload wake"))?.state === "pending", "Reload must finish before due");
  await expectDelivery(a.id, "reload wake");
  console.log("PASS 1: pending row delivered to A after plugin reload");

  due = Date.now() + 6_000;
  await enqueue(run, "replacement wake", due);
  await rpc("replace", { questId, threadId: b.id });
  assert(Date.now() < due && (await row("replacement wake"))?.state === "pending", "Replacement must finish before due");
  await expectDelivery(b.id, "replacement wake");
  assert.deepEqual(await userPackets(a.id, "replacement wake"), []);
  assert.equal((await show(worker.id)).parentThreadId, a.id);
  const moved = await rpc<Thread>("reparent", { threadId: worker.id, parentThreadId: b.id });
  assert.equal(moved.parentThreadId, b.id);
  assert.equal((await show(worker.id)).parentThreadId, b.id);
  const parentEvent = (await trace(worker.id)).some(({ type }) => type === "experimental_thread.parentChanged");
  console.log(`PASS 2: replacement woke only B; worker reparented A to B; parentChanged=${parentEvent}`);

  for (let i = 0; i < 4; i++) {
    await bb("thread", "tell", b.id, `compaction seed ${i} ${"context ".repeat(6_000)}`, "--json");
    await settled(b.id);
  }
  let compactError: unknown;
  const compact = bb("thread", "compact", b.id, "--json").catch((error: unknown) => { compactError = error; });
  const release = join(repo, ".fixture-compact-release");
  try {
    await until("Pi starts manual compaction", async () => {
      if (compactError) throw compactError;
      return existsSync(join(repo, ".fixture-compacting")) ? true : undefined;
    });
    await enqueue(run, "compaction wake");
    await until("BB accepts wake while compacting", async () => (await row("compaction wake"))?.state === "sent" ? true : undefined);
    assert.deepEqual(await userPackets(b.id, "compaction wake"), []);
    const queued = await rpc<{ ok: boolean; delivery: string; queuedMessage?: { id: string; waitingOn: unknown } }>("send", {
      threadId: b.id, text: "fixture queued receipt",
    });
    assert(queued.ok && queued.delivery === "queued" && queued.queuedMessage?.id);
    console.log("SDK queued receipt:", JSON.stringify({ ...queued, queuedMessage: { id: "<row>", waitingOn: queued.queuedMessage.waitingOn } }));
  } finally {
    writeFileSync(release, "1");
  }
  await compact;
  if (compactError) throw compactError;
  const packet = await expectDelivery(b.id, "compaction wake");
  const compaction = (await timeline(b.id)).rows.find(({ operationKind }) => operationKind === "compaction");
  assert(compaction, "No compaction operation in the timeline");
  console.log(`PASS 3: ${compaction.title} (${compaction.status}); pointer first (${Buffer.byteLength(packet.split("\n")[0]!)} bytes)`);

  for (const scope of [{}, { questId }]) {
    const id = scope.questId ? "quest hold wake" : "global pause wake";
    await rpc("pause", { ...scope, held: true });
    await enqueue(run, id);
    await setTimeout(5_250);
    assert.equal((await row(id))?.state, "pending");
    assert.deepEqual(await userPackets(b.id, id), []);
    await rpc("pause", { ...scope, held: false });
    await expectDelivery(b.id, id);
  }
  console.log("PASS 4: global pause and independent quest hold each held, then released one delivery");

  await bb("thread", "tell", worker.id, "fixture stop", "--json");
  await settled(worker.id, "active");
  await bb("thread", "stop", worker.id, "--json");
  const stopped = await settled(worker.id);
  let stoppedRetry: unknown;
  try { await bb("thread", "retry", worker.id, "--json"); }
  catch (error) { stoppedRetry = error; }
  assert(stoppedRetry && /no_failed_turn|no failed turn/i.test(String(stoppedRetry)), String(stoppedRetry));
  console.log(`Stopped turn settled ${stopped.status}; retry refused: no_failed_turn`);

  const tell = (prompt: string) => bb("thread", "tell", worker.id, prompt, "--json");
  const failures = async () => (await rpc<{ kind: string }[]>("history", questId)).filter(({ kind }) => kind === "thread-failed");
  await tell("fixture retry");
  await settled(worker.id, "error");
  const retry = JSON.parse(await bb("thread", "retry", worker.id, "--send-at", "10s", "--json"));
  assert.equal(retry.delivery, "queued");
  await setTimeout(5_250);
  assert.deepEqual(await failures(), []);
  await settled(worker.id);
  assert.deepEqual(await failures(), []);

  await tell("fixture final");
  await settled(worker.id, "error");
  await until("terminal failure appended once", async () => (await failures()).length === 1 ? true : undefined);
  const events = (await trace(worker.id)).map(({ type, status }) => status ? `${type}:${status}` : type);
  assert(events.includes("thread.failed:error") && events.includes("turn.failed"));
  console.log(`PASS 5: ${events.join(", ")}; retry cleared; only the unretried error became final`);

  for (const [threadId, id] of [[a.id, "reload wake"], [b.id, "replacement wake"], [b.id, "compaction wake"],
    [b.id, "global pause wake"], [b.id, "quest hold wake"]] as const) {
    assert.equal((await userPackets(threadId, id)).length, 1, `Not delivered exactly once: ${id}`);
  }
  assert.equal((await failures()).length, 1);
}

if (phase === "--after-restart") {
  const { pid, run } = JSON.parse(readFileSync(statePath, "utf8")) as { pid: string; run: Run };
  assert.notEqual(readFileSync(join(root, "pid"), "utf8"), pid, "The scratch server has not restarted");
  assert(run.repo.startsWith(join(root, "delivery-repo-")) && run.labDir?.startsWith(join(root, "stage-")),
    "Invalid scratch ownership record");
  try {
    assert(run.a);
    await expectDelivery(run.a.id, "restart wake");
    await setTimeout(5_250);
    assert.equal((await userPackets(run.a.id, "restart wake")).length, 1);
    console.log("PASS 6: different server process, same data directory; outstanding row delivered once after restart");
  } finally {
    await cleanup(run);
  }
} else {
  const run = await prepare();
  if (phase === "cases") {
    try { await cases(run); }
    finally { await cleanup(run); }
  } else {
    try {
      await enqueue(run, "restart wake", Date.now() + 8_000);
      assert.equal((await row("restart wake"))?.state, "pending");
      writeFileSync(statePath, JSON.stringify({ run, pid: readFileSync(join(root, "pid"), "utf8") }), { mode: 0o600 });
      console.log("Restart checkpoint: wake is pending; restart the scratch server now");
    } catch (error) {
      await cleanup(run);
      throw error;
    }
  }
}
