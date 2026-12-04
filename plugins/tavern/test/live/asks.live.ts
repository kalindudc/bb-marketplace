import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { AskView } from "../../src/core/ask.ts";
import { fakeBinDir, scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { root, bb } = scratch;
await assertLabAbsent(scratch);
const bin = join(root, "bin");
const extension = join(root, "home/.pi/agent/extensions");
const launcher = join(bin, "pi");
const provider = join(extension, "scripted-provider.ts");
assert(!existsSync(launcher) && !existsSync(provider), "A Pi fixture already exists in this scratch root.");
const { cwd, log } = scratchRepo(root);
cpSync(join(fakeBinDir, "kubectl"), join(bin, "kubectl"), { errorOnExist: true, force: false });
cpSync(join(fakeBinDir, "fake.mjs"), join(bin, "fake.mjs"), { errorOnExist: true, force: false });
mkdirSync(extension, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), provider, { errorOnExist: true, force: false });
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
writeFileSync(launcher, `#!/bin/sh\nexport PATH=${JSON.stringify(bin)}:"$PATH" FAKE_LOG=${JSON.stringify(log)}\nexec ${JSON.stringify(pi)} "$@"\n`,
  { mode: 0o700, flag: "wx" });
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern Lab Asks", "--root", cwd, "--json"));
assert(project);
const lab = stageLab(root, project, "delivery");
const inputFile = join(root, "ask-rpc.json");
const draft = {
  question: "Which fixture should I use?", why: "You own the baseline.", meanwhile: "I will prepare both.",
  options: [{ label: "Alpha", detail: "Keep the original." }, { label: "Beta", detail: "Use the new one." }], recommendation: 2,
};
async function rpc<T>(method: string, input: unknown): Promise<T> {
  writeFileSync(inputFile, JSON.stringify(input), { mode: 0o600 });
  return JSON.parse(await bb("plugin", "rpc", "call", labId, method, "--json", "--input-file", inputFile));
}
async function until<T>(label: string, check: () => Promise<T>) {
  const deadline = Date.now() + 25_000;
  do {
    const result = await check();
    if (result) return result;
    await setTimeout(200);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

try {
  await bb("plugin", "install", lab, "--yes");
  const loaded = (await scratch.list()).find(({ id }) => id === labId);
  assert.equal(loaded?.status, "running", loaded?.statusDetail);
  await bb("plugin", "config", labId, "set", "keeperModel", "tavern-fixture/scripted");
  const { keeper, quest } = JSON.parse(await bb(labId, "start", "Scripted ask fixture", "--project", project, "--json"));
  const threadId = keeper.threadId as string;
  const tell = (text: string) => bb("thread", "tell", threadId, text, "--json");
  const transcript = () => bb("thread", "messages", threadId, "--json", "--all");
  const list = () => rpc<AskView[]>("ask.list", { questId: quest.questId });
  const get = (id: string) => rpc<AskView>("ask.get", { id });
  const answer = (ask: AskView, answer: object) => rpc<AskView>("ask.answer", { id: ask.id, version: ask.version, answer });
  const tool = (args: object) => tell(`fixture-ask ${JSON.stringify(args)}`);
  async function create(question: string, defaultAt?: number) {
    await tool({ action: "ask", draft: { ...draft, question, ...(defaultAt && { defaultAt }) } });
    return until(question, async () => (await list()).find((row) => row.question === question));
  }
  async function receives(marker: string) {
    const fixtureText = `Fixture ${marker}`;
    const reply = `Received once: ${fixtureText}`;
    const count = async () => {
      const { rows } = await rpc<{ rows: { kind: string; role?: string; text?: string }[] }>("delivery.timeline", threadId);
      return rows.filter((row) => row.kind === "conversation" && row.role === "user" && row.text?.includes(fixtureText)).length;
    };
    await until(reply, async () => (await transcript()).includes(reply));
    assert.equal(await count(), 1);
    return count;
  }

  const plain = await create("Choose a fixture");
  await until("directive in Keeper reply", async () => (await transcript()).includes(plain.id));
  assert.match(await bb(labId, "asks"), new RegExp(`#ask-${plain.id}`));
  await tell(`answer ${plain.id} v1: Fixture own answer`);
  const received = await receives("own answer");
  const accepted = (await get(plain.id)).answer;
  assert.equal(accepted?.text, "Fixture own answer");
  assert.equal(accepted.surface, "thread");
  await assert.rejects(answer(plain, { action: "option", option: 1 }), /Already answered/);
  assert.equal(await received(), 1);
  assert.equal((await list()).length, 0);
  console.log("PASS: the scripted Keeper issued the card; an unscoped tell answered in the user's own words and reached the Keeper once. A second answer was refused.");

  const old = await create("Old decision");
  await tool({ action: "revise", id: old.id, version: old.version, reason: "The baseline changed.", draft: { ...draft, question: "Revised decision" } });
  const revised = await until("revised decision", async () => (await list()).find((row) => row.question === "Revised decision"));
  assert.equal(revised.version, 2);
  assert.equal((await get(old.id)).replacedBy, revised.id);
  await assert.rejects(answer(old, { action: "words", text: "Stale answer" }), /withdrawn.*baseline changed/);
  await answer(revised, { action: "option", option: 2, note: "Fixture note for Keeper" });
  const note = await receives("note for Keeper");
  assert.equal((await get(revised.id)).answer?.note, "Fixture note for Keeper");
  assert.equal(await note(), 1);
  const retired = await create("Withdraw me");
  await tool({ action: "withdraw", id: retired.id, version: retired.version, reason: "No longer needed." });
  await until("withdrawal", async () => (await get(retired.id)).status === "withdrawn");
  console.log("PASS: a revision left a withdrawal receipt and rejected stale answers; an option and its note reached the Keeper once; the Keeper could withdraw.");

  const timer = await create("Timed decision", Date.now() + 10_000);
  await bb("plugin", "reload", labId);
  await until("timed default after reload", async () => (await get(timer.id)).answer?.by === "default");
  await assert.rejects(answer(timer, { action: "option", option: 1 }), /Already answered/);
  console.log("PASS: one timed default survived a plugin reload and won the same answer write.");

  await tell("fixture-apply");
  const held = await until("held production fixture", async () => (await list()).find((row) => row.exact?.kind === "production"));
  assert(!existsSync(log), "The fake cluster write ran without a grant.");
  const sent = await answer(held, { action: "words", text: "Fixture exact-act message" });
  assert.equal(sent.status, "open");
  await receives("exact-act message").catch(async (error) => {
    const history = await rpc<{ kind: string; detail: { noteId?: string } }[]>("delivery.history", quest.questId);
    const noteId = history.find(({ kind }) => kind === "ask-message")?.detail.noteId;
    console.error(JSON.stringify({ delivery: noteId ? await rpc("delivery.row", noteId) : null,
      timeline: await rpc("delivery.timeline", threadId), thread: JSON.parse(await bb("thread", "show", threadId, "--json")) }));
    throw error;
  });
  assert.equal((await get(held.id)).status, "open");
  assert(!existsSync(log), "Own words approved an exact act.");
  await answer(held, { action: "approve" });
  await assert.rejects(answer(held, { action: "approve" }), /Already answered/);
  await tell("fixture-apply");
  await until("one fake command ran", async () => existsSync(log));
  await until("used receipt", async () => (await get(held.id)).exact?.state === "used");
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1);
  console.log("PASS: an exact act counted as an ask, own words approved nothing, and the named button granted one fake execution.");
} finally {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
