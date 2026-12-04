import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { PauseControl } from "../../src/server/guard/pause.ts";
import { SWEEP_MS } from "../../src/server/outbox.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { root, bb } = scratch;
const home = join(root, "home");
const pi = join(root, "bin", "pi");
const extensions = join(home, ".pi", "agent", "extensions");
const provider = join(extensions, "scripted-provider.ts");
const kubectl = join(root, "bin", "kubectl");
await assertLabAbsent(scratch);
assert(!existsSync(pi) && !existsSync(provider) && !existsSync(kubectl), "A Pi fixture is already staged");
const repo = mkdtempSync(join(root, "pause-repo-"));
const inputFile = join(repo, "rpc.json");
let project: string | undefined;
let labDir: string | undefined;
type Thread = { id: string; status: string; projectId: string };
type State = Awaited<ReturnType<PauseControl["status"]>>;
type Timeline = { rows: { kind: string; role?: string; text?: string }[] };

async function rpc<T>(method: string, input: unknown): Promise<T> {
  writeFileSync(inputFile, JSON.stringify(input), { mode: 0o600 });
  return JSON.parse(await bb("plugin", "rpc", "call", labId, method, "--json", "--input-file", inputFile));
}

async function until(label: string, check: () => Promise<boolean>) {
  const deadline = Date.now() + 25_000;
  do {
    if (await check()) return;
    await setTimeout(200);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

const hostStatus = async (id: string): Promise<string> => JSON.parse(await bb("thread", "show", id, "--json")).thread.status;
const status = (questId?: string) => rpc<State>("pause.status", questId ? { questId } : {});
const tell = (id: string, text: string) => bb("thread", "tell", id, text, "--json");
const tellQueued = async (id: string, text: string, reason: RegExp) => {
  const result = JSON.parse(await tell(id, text));
  assert.equal(result.delivery, "queued", "BB did not queue the held message");
  assert.match(result.queuedMessage.waitingOn.reason, reason);
};
const row = (id: string) => rpc<{ state: string }>("delivery.row", id);
const userMessages = async (id: string) => (await rpc<Timeline>("delivery.timeline", id)).rows
  .filter(({ kind, role }) => kind === "conversation" && role === "user").map(({ text }) => text);
const count = async (id: string, marker: string) => (await userMessages(id)).filter((text) =>
  text === marker || text?.endsWith(`\n\n${marker}`)).length;
const expectSent = async (threadId: string, wake: string, message: string) => {
  await until(`${wake} and held text delivered once`, async () => {
    const wakes = await count(threadId, wake);
    const messages = await count(threadId, message);
    assert(wakes <= 1 && messages <= 1, "Duplicate delivery");
    return (await row(wake)).state === "sent" && wakes === 1 && messages === 1;
  });
};

async function spawn(title: string): Promise<string> {
  const thread: Thread = JSON.parse(await bb("thread", "spawn", "--project", project!, "--environment", repo,
    "--provider", "pi", "--model", "tavern-fixture/scripted", "--permission-mode", "full",
    "--title", title, "--prompt", "fixture seed", "--json"));
  assert.equal(thread.projectId, project);
  await until(`${title}: fixture seed settled`, async () => {
    const status = await hostStatus(thread.id);
    if (status === "error") throw new Error(`${title}: fixture seed failed: ${await bb("thread", "show", thread.id, "--json")}`);
    return status === "idle";
  });
  return thread.id;
}

async function startLong(threadId: string, marker: "a" | "b") {
  const started = join(repo, `.started-${marker}`);
  rmSync(started, { force: true });
  await tell(threadId, `fixture-long-${marker}`);
  await until(`sleep ${marker} running`, async () => existsSync(started) && await hostStatus(threadId) === "active");
}

async function expectStopped(threadId: string, marker: "a" | "b", questId?: string) {
  await until(`sleep ${marker} stopped and confirmed`, async () =>
    await hostStatus(threadId) === "idle" && (await status(questId)).stopping.length === 0);
  assert(!existsSync(join(repo, `.finished-${marker}`)), `sleep ${marker} finished rather than stopping`);
}

try {
  execFileSync("git", ["init", "-q", repo], { env: { PATH: process.env.PATH, HOME: home } });
  mkdirSync(extensions, { recursive: true });
  cpSync(join(liveDir, "lab", "scripted-provider.ts"), provider);
  symlinkSync(execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim(), pi);
  writeFileSync(kubectl, "#!/bin/sh\\ntouch .fake-command-ran\\n", { mode: 0o700 });
  ({ id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern Lab Pause", "--root", repo, "--json")));
  assert(project, "No scratch project ID");
  labDir = stageLab(root, project, "delivery");
  await bb("plugin", "install", labDir, "--yes");
  const lab = (await scratch.list()).find(({ id }) => id === labId);
  assert(lab?.status === "running", `Lab did not load: ${lab?.statusDetail ?? lab?.status ?? "not installed"}`);

  const a = await spawn("Pause keeper A");
  const b = await spawn("Pause keeper B");
  const workerA = await spawn("Pause worker A");
  const aQuest = await rpc<string>("delivery.setup", { threadId: a, workerId: workerA });
  const bQuest = await rpc<string>("delivery.setup", { threadId: b, workerId: await spawn("Pause worker B") });

  await startLong(a, "a");
  const due = Date.now() + SWEEP_MS;
  assert(await rpc<boolean>("delivery.enqueue", { questId: aQuest, id: "global pause wake", notBefore: due }));
  const pausing = await rpc<State>("pause.pause", {});
  assert.equal(pausing.label, "Pausing · 1 stopping");
  assert.deepEqual(pausing.stopping, [a]);
  await expectStopped(a, "a");
  const paused = await status();
  assert.match(paused.label, /^Paused /);
  assert.match(paused.detail, /4 Tavern threads.*does not undo/);
  await tellQueued(a, "queued during global pause", /Pause all/);
  const refused = await scratch.call([labId, "resume"], b).then(() => "", String);
  assert.match(refused, /only you can resume/i);
  await scratch.call(["thread", "tell", a, "Resume all", "--json"], b);
  assert((await status()).global, "A relayed resume lifted Pause all");
  await setTimeout(Math.max(0, due - Date.now()) + SWEEP_MS);
  assert.equal((await row("global pause wake")).state, "pending");
  assert.equal(await count(a, "queued during global pause"), 0);
  await tell(a, "Resume all");
  await expectSent(a, "global pause wake", "queued during global pause");
  assert.equal((await status()).global, null);
  console.log("PASS global: Pausing · 1 stopping → Paused; BB confirmed idle; scoped resume refused; typed resume delivered the outbox item and queued text once.");

  await startLong(a, "a");
  await startLong(b, "b");
  const hold = await rpc<State>("pause.pause", { questId: aQuest });
  assert.equal(hold.label, "Pausing · 1 stopping");
  assert.deepEqual(hold.stopping, [a]);
  await expectStopped(a, "a", aQuest);
  assert.equal(await hostStatus(b), "active");
  assert.equal((await status(bQuest)).quest, null);
  assert(await rpc<boolean>("delivery.enqueue", { questId: aQuest, id: "quest hold wake", notBefore: Date.now() }));
  await tellQueued(a, "queued during quest hold", /this quest is paused/i);

  assert.deepEqual((await rpc<State>("pause.pause", {})).stopping, [b]);
  await expectStopped(b, "b");
  assert.equal((await rpc<State>("pause.resume", {})).global, null);
  assert((await status(aQuest)).quest, "Resume all cleared an independent quest hold");
  await tell(b, "unheld quest after Resume all");
  await until("B resumed", async () => await count(b, "unheld quest after Resume all") === 1);
  assert.equal((await row("quest hold wake")).state, "pending");
  assert.equal(await count(a, "queued during quest hold"), 0);
  await tell(a, "Resume quest");
  await expectSent(a, "quest hold wake", "queued during quest hold");
  assert.equal((await status(aQuest)).quest, null);
  assert.equal(await count(a, "global pause wake"), 1);
  console.log("PASS quest: only its turn stopped; Resume all left its hold and both queues intact; typed Resume quest delivered each once.");

  const child = await spawn("Pause descendant");
  await rpc("delivery.reparent", { threadId: child, parentThreadId: workerA });
  await tell(child, "fixture-apply");
  type Card = { id: string; actor: string; kind: string; command: string } | null;
  const card = () => rpc<Card>("heldCard", { threadId: a });
  await until("child production card on the Keeper's thread", async () => (await card())?.actor === child);
  const held = await card();
  assert(held && held.kind === "production" && held.command === "kubectl --context prod-x apply -f x.yaml");
  assert(!existsSync(join(repo, ".fake-command-ran")), "The guarded descendant ran the fake command");
  const ask = await rpc<{ id: string; version: number }>("ask.get", { heldThreadId: a });
  assert.equal((await rpc<{ status: string }>("ask.answer", { id: ask.id, version: ask.version, answer: { action: "decline" } })).status, "answered");
  await until("descendant idle after decision", async () => await hostStatus(child) === "idle");
  await startLong(child, "a");
  assert.deepEqual((await rpc<State>("pause.pause", { questId: aQuest })).stopping, [child]);
  await expectStopped(child, "a", aQuest);
  await tellQueued(child, "queued descendant work", /this quest is paused/i);
  await rpc("pause.resume", { questId: aQuest });
  await until("descendant resumed", async () => await count(child, "queued descendant work") === 1);
  console.log("PASS descendant: a worker's child got the Pi guard and exact production card, stopped with the quest, and resumed once.");
} finally {
  try {
    if (project) await bb("project", "delete", project, "--yes", "--json");
  } finally {
    if (labDir) await removeLab(scratch, labDir);
    for (const path of [pi, kubectl, extensions, repo]) rmSync(path, { recursive: true, force: true });
  }
}
