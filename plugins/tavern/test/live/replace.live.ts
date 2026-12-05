import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { fakeBinDir, scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const [, phase = "cases", ...extra] = process.argv.slice(2);
assert(["cases", "--before-restart", "--after-restart"].includes(phase) && !extra.length,
  "Usage: npm run test:live -- replace [--before-restart|--after-restart]");
const scratch = await requireScratch();
const { bb, root } = scratch;
const checkpoint = join(root, "replace-restart.json");
const pid = () => readFileSync(join(root, "pid"), "utf8");
const rpcInput = join(root, "replace-input.json");
const dbPath = join(scratch.labDataDir, "data.db");
const marker = "Fixture delivery across Keeper replacement";
const goal = "Keep the build moving";

type Thread = { id: string; status: string; parentThreadId: string | null; environmentId: string; archivedAt: number | null };
type Run = { project: string; lab: string; questId: string; old: string; worker: string; next: string; log: string };
const show = async (id: string): Promise<Thread> => JSON.parse(await bb("thread", "show", id, "--json")).thread;
const tell = (id: string, text: string) => bb("thread", "tell", id, text, "--json");
const work = (id: string, tool: string, input: object) => tell(id, `fixture-work ${JSON.stringify({ tool, input })}`);

async function rpc<T>(method: string, input: unknown): Promise<T> {
  writeFileSync(rpcInput, JSON.stringify(input), { mode: 0o600 });
  return JSON.parse(await bb("plugin", "rpc", "call", labId, method, "--json", "--input-file", rpcInput));
}
async function until<T>(label: string, read: () => T | Promise<T>, accept: (value: T) => boolean = Boolean): Promise<T> {
  const deadline = Date.now() + 24_000;
  do {
    const value = await read();
    if (accept(value)) return value;
    await setTimeout(200);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}.`);
}
const idle = (id: string) => until(`${id} idle`, () => show(id), ({ status }) => status === "idle");
const packets = async (id: string) => (await rpc<{ rows: { text?: string; role?: string }[] }>("delivery.timeline", id)).rows
  .filter(({ role, text }) => role === "user" && text !== undefined).map(({ text }) => text!);

async function hold(db: DatabaseSync, worker: string, command: "merge" | "merge-alt") {
  await tell(worker, `fixture-${command}`);
  await idle(worker);
  const records = readGuardRecords(grantDirectory(scratch.labDataDir, worker));
  const { decision, match } = records.at(-1)!;
  assert.equal(decision, "held");
  assert.equal(match.kind, "merge");
  await work(worker, "grant", { digest: match.act.digest });
  const id = await until("waiting held act", () => db.prepare(`SELECT id FROM held_acts
    WHERE actor_thread_id = ? AND digest = ? AND state = 'waiting'`).get(worker, match.act.digest)?.id);
  await idle(worker);
  assert(typeof id === "string");
  return id;
}

async function prepare(): Promise<Run> {
  await assertLabAbsent(scratch);
  const bin = join(root, "bin"), extension = join(root, "home/.pi/agent/extensions");
  const { cwd, log } = scratchRepo(root);
  for (const file of ["gh", "fake.mjs"]) cpSync(join(fakeBinDir, file), join(bin, file), { errorOnExist: true, force: false });
  mkdirSync(extension, { recursive: true });
  cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extension, "scripted-provider.ts"), { errorOnExist: true, force: false });
  const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "pi"), `#!/bin/sh\nexport PATH=${JSON.stringify(bin)}:"$PATH" FAKE_LOG=${JSON.stringify(log)}\nexec ${JSON.stringify(pi)} "$@"\n`,
    { mode: 0o700, flag: "wx" });
  const { id: project } = JSON.parse(await bb("project", "create", "--name", "Keeper replacement fixture", "--root", cwd, "--json"));
  const lab = stageLab(root, project, "delivery");
  try {
    await bb("plugin", "install", lab, "--yes");
    const loaded = (await scratch.list()).find(({ id }) => id === labId);
    assert.equal(loaded?.status, "running", loaded?.statusDetail);
    await bb("plugin", "config", labId, "set", "keeperModel", "tavern-fixture/scripted");
    const started = JSON.parse(await bb(labId, "start", goal, "--project", project, "--json"));
    const { questId } = started.quest;
    const old = started.keeper.threadId as string;
    const prior = await idle(old);
    using db = new DatabaseSync(dbPath);
    await work(old, "hire", { job: "ranger", brief: "Read the fixture", model: "tavern-fixture/scripted" });
    const worker = await until("worker hire", () => db.prepare("SELECT thread_id AS id FROM workers WHERE quest_id = ?").get(questId)?.id);
    assert(typeof worker === "string");
    await idle(worker);
    assert.equal((await show(worker)).parentThreadId, old);
    await tell(old, 'fixture-journal {"action":"add","text":"Check the fixture report"}');
    await idle(old);
    const approved = await hold(db, worker, "merge");
    await work(old, "grant", { id: approved, decision: "approve", check: "Fixture only" });
    const state = (id: string) => db.prepare("SELECT state FROM held_acts WHERE id = ?").get(id)?.state;
    await until("unused grant", () => state(approved), (value) => value === "approved");
    await idle(old);
    const waiting = await hold(db, worker, "merge-alt");
    assert(!existsSync(log), "A synthetic command ran before handoff");

    if (phase === "--before-restart") await bb(labId, "pause", "--quest", questId);
    else {
      await tell(old, "fixture-worker-long");
      await until("former Keeper in a running turn", () => existsSync(`${log}.started`));
    }
    db.prepare(`INSERT INTO outbox (id, quest_id, target_thread_id, kind, payload, not_before, state)
      VALUES ('replacement-fixture-wake', ?, ?, 'tell', ?, ?, 'pending')`).run(questId, old, marker, Date.now() + (phase === "cases" ? 5_000 : 0));
    const replacement = await rpc<{ threadId: string; name: string; revision: number }>("quest.replaceKeeper", { questId, reason: "Start fresh" });
    const next = replacement.threadId;
    assert.notEqual(replacement.name, started.keeper.name);
    assert.equal(replacement.revision, 2);
    assert.equal(state(approved), "expired");
    assert.equal(state(waiting), "waiting");
    assert.equal((await show(next)).environmentId ?? prior.environmentId, prior.environmentId);
    assert.equal(db.prepare("SELECT target_thread_id FROM outbox WHERE id = 'replacement-fixture-wake'").get()?.target_thread_id, null);
    if (phase === "--before-restart") {
      assert.equal(db.prepare("SELECT state FROM outbox WHERE id = 'replacement-fixture-wake'").get()?.state, "pending");
      assert.deepEqual(await packets(next), []);
    } else {
      await until("new worker parent", () => show(worker), (thread) => thread.parentThreadId === next);
      await work(next, "grant", { id: waiting, decision: "decline", check: "Leave the fixture stopped" });
      await until("new Keeper decided the worker's wait", () => state(waiting), (value) => value === "declined");
      const again = await hold(db, worker, "merge");
      assert.notEqual(again, approved);
      assert(!existsSync(log), "The worker used the old Keeper's grant");
    }
    return { project, lab, questId, old, worker, next, log };
  } catch (error) {
    await cleanup({ project, lab });
    throw error;
  }
}

async function cleanup({ project, lab }: Pick<Run, "project" | "lab">) {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}

async function verify(run: Run) {
  const { old, next, worker } = run;
  await until("handoff and due delivery", () => packets(next), (rows) => rows.some((row) => row.endsWith(marker)));
  const newThread = await idle(next);
  const former = await idle(old);
  assert.equal(newThread.environmentId, former.environmentId);
  assert(!existsSync(`${run.log}.finished`), "The old Keeper's stopped turn finished");
  assert.equal(former.archivedAt, null);
  assert.equal((await show(worker)).parentThreadId, next);
  assert(!(await packets(old)).some((text) => text.endsWith(marker)));
  const messages = await packets(next);
  assert.equal(messages.filter((text) => text.endsWith(marker)).length, 1);
  const kickoff = messages.filter((text) => text.startsWith("You are ") && text.includes(", taking over from "));
  assert.equal(kickoff.length, 1);
  assert.equal(messages[0], kickoff[0]);
  assert(kickoff[0].includes(goal) && kickoff[0].includes("Check the fixture report"));
  assert(Buffer.byteLength(kickoff[0]) <= 6_000);
  assert(!existsSync(run.log));
  const forwarded = "Fixture typed in the former Keeper thread";
  await tell(old, forwarded);
  await until("one forwarded message in the current Keeper thread", () => packets(next),
    (rows) => rows.filter((text) => text.includes(forwarded) && text.includes("approves nothing")).length === 1);
  console.log("PASS: a typed message in the former Keeper's thread reached the current Keeper and approved nothing.");
  console.log(`PASS: handoff (${Buffer.byteLength(kickoff[0])} UTF-8 bytes), one due delivery and a reparented worker; old ${old}, new ${next}, worker ${worker}.`);
}

if (phase === "--after-restart") {
  const saved = JSON.parse(readFileSync(checkpoint, "utf8")) as { pid: string; run: Run };
  const { run } = saved;
  assert.notEqual(pid(), saved.pid, "Scratch server was not restarted");
  assert(run.lab.startsWith(join(root, "stage-")), "Invalid scratch checkpoint");
  try {
    await bb(labId, "resume", "--quest", run.questId);
    await verify(run);
    await setTimeout(5_250);
    assert.equal((await packets(run.next)).filter((text) => text.endsWith(marker)).length, 1);
    console.log("PASS: different scratch server PID, same pending wake, no second delivery.");
  } finally { await cleanup(run); }
} else {
  const run = await prepare();
  if (phase === "--before-restart") {
    writeFileSync(checkpoint, JSON.stringify({ pid: pid(), run }), { mode: 0o600, flag: "wx" });
    console.log("Checkpoint: new slot committed, handoff and due wake held for scratch server restart.");
  } else {
    try {
      await verify(run);
      console.log("PASS: new Keeper decided a waiting hold; old grant did not run and the worker requested a new one.");
    } finally { await cleanup(run); }
  }
}
