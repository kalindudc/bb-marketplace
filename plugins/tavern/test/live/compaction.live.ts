import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { AGENT_BUDGET, assertByteCeiling } from "../../src/agents/budget.ts";
import { fakeBinDir, scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

type Call = { threadId: string; kind: "summary" | "turn"; lastText: string; approvalWake: boolean; compacted: boolean;
  historyHasStep: boolean; blocks: number; standing?: string; recoveryCalls: number; reply: string };
type Ask = { id: string; version: number; question: string; exact?: { command: string } | null; status: string };
const scratch = await requireScratch({ sandboxed: true });
const { root, bb } = scratch;
await assertLabAbsent(scratch);
const bin = join(root, "bin"), agent = join(root, "home/.pi/agent");
const launcher = join(bin, "pi"), provider = join(agent, "extensions/compaction-provider.ts");
const settings = join(agent, "settings.json"), callLog = join(root, "compaction-calls.jsonl");
const files = [launcher, provider, callLog, join(bin, "gh"), join(bin, "fake.mjs")];
for (const path of files) assert(!existsSync(path), `Fixture path already exists: ${path}`);
const savedSettings = existsSync(settings) ? readFileSync(settings, "utf8") : undefined;
const { cwd, log } = scratchRepo(root);
const model = "compaction-fixture/scripted";
const rows = () => existsSync(callLog) ? readFileSync(callLog, "utf8").trim().split("\n").map((line): Call => JSON.parse(line)) : [];
const inputPath = join(root, "compaction-rpc.json");
const rpc = async <T>(method: string, input: unknown): Promise<T> => {
  writeFileSync(inputPath, JSON.stringify(input), { mode: 0o600 });
  return JSON.parse(await bb("plugin", "rpc", "call", labId, method, "--json", "--input-file", inputPath));
};
async function until<T>(label: string, check: () => Promise<T> | T, ms = 30_000) {
  const deadline = Date.now() + ms;
  do {
    const value = await check();
    if (value) return value;
    await setTimeout(250);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

let project: string | undefined, lab: string | undefined;
try {
  execFileSync("git", ["remote", "set-url", "origin", cwd], { cwd });
  execFileSync("git", ["switch", "trunk"], { cwd });
  mkdirSync(join(agent, "extensions"), { recursive: true });
  cpSync(join(liveDir, "compaction-provider.ts"), provider, { force: false, errorOnExist: true });
  for (const file of ["gh", "fake.mjs"]) cpSync(join(fakeBinDir, file), join(bin, file), { force: false, errorOnExist: true });
  const config = savedSettings === undefined ? {} : JSON.parse(savedSettings);
  writeFileSync(settings, JSON.stringify({ ...config, compaction: { enabled: true, keepRecentTokens: 50 } }), { mode: 0o600 });
  const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
  writeFileSync(launcher, `#!/bin/sh\nexport PATH=${JSON.stringify(bin)}:"$PATH" COMPACTION_LOG=${JSON.stringify(callLog)} FAKE_LOG=${JSON.stringify(log)}\nexec ${JSON.stringify(pi)} "$@"\n`,
    { mode: 0o700, flag: "wx" });
  ({ id: project } = JSON.parse(await bb("project", "create", "--name", "Compaction fixture", "--root", cwd, "--json")));
  assert(project);
  lab = stageLab(root, project, "delivery");
  await bb("plugin", "install", lab, "--yes");
  const loaded = (await scratch.list()).find(({ id }) => id === labId);
  assert.equal(loaded?.status, "running", loaded?.statusDetail);
  await bb(labId, "settings", "set", `keeperModel=${model}`);
  const { keeper, quest } = JSON.parse(await bb(labId, "start", "Verify a migration and report its result", "--project", project, "--json"));
  const threadId: string = keeper.threadId, questId: string = quest.questId;
  const idle = async (id = threadId) => JSON.parse(await bb("thread", "show", id, "--json")).thread.status === "idle";
  const calls = () => rows().filter(row => row.threadId === threadId);
  async function tell(text: string) {
    const before = calls().length;
    await bb("thread", "tell", threadId, text, "--json");
    await until(text.slice(0, 40), async () => calls().length > before && await idle());
  }
  const tool = (name: string, args: object) => tell("fixture-call " + JSON.stringify({ name, arguments: args }));
  await until("initial turn", async () => calls().length && await idle());
  await tool("lab_plan", { basedOn: 0, section: "doneWhen", id: "dw1", text: "ZETA-9 verification passes on the final commit" });
  await tool("lab_plan", { basedOn: 1, section: "notes", id: "decision-db", text: "Use SQLite, not Postgres" });
  for (const text of ["Step 1: draft migration", "Step 2: run ZETA-9 verification", "Step 3: open the fixture PR"]) {
    await tool("lab_journal", { action: "add", text });
  }
  const [{ id: step1 }, { id: step2 }] = (await rpc<{ entries: { id: string }[] }>("journal.get", { threadId })).entries;
  await tool("lab_journal", { action: "start", id: step1 });
  await tool("lab_journal", { action: "done", id: step1, evidence: [{ kind: "note", ref: "migration drafted" }] });
  await tool("lab_journal", { action: "start", id: step2 });
  const asks = () => rpc<Ask[]>("ask.list", { questId });
  const questions = ["Confirm SQLite?", "Which port should the fixture use?", "Which log level for ZETA-9?"];
  for (const question of questions) {
    await tool("lab_ask", { action: "ask", draft: { question, why: "Needs the user.", meanwhile: "Waiting.",
      options: [{ label: "Alpha", detail: "Pick A" }, { label: "Beta", detail: "Pick B" }], recommendation: 1 } });
  }
  const saved = (await asks()).filter(ask => questions.includes(ask.question));
  assert.equal(saved.length, 3);
  await tool("lab_hire", { job: "ranger", brief: "Read the test evidence and report back", model });
  const worker = await until("a worker sees standing", async () => {
    const row = rows().find(row => row.threadId !== threadId && row.standing?.includes("Reports to:"));
    return row && await idle(row.threadId) ? row : undefined;
  });
  assert(worker.standing && worker.standing.includes("Read the test evidence and report back"));
  const workerBytes = Buffer.byteLength(worker.standing);
  assertByteCeiling("Live worker", workerBytes, AGENT_BUDGET.roles.ranger.standing);
  console.log(`Worker block: ${workerBytes} bytes, reports to its Keeper.`);
  for (const body of ["first fixture", "second fixture"]) {
    await tool("bash", { command: `gh pr comment 42 --body "${body}"`, timeout: 10 });
  }
  assert(!existsSync(log), "Nothing should run before approval.");
  const held = (await asks()).find(ask => ask.exact?.command.includes("first fixture") && ask.status === "open");
  assert(held, "The first hold should have an open exact-act card.");
  await tell("fixture-resume");
  const before = calls().at(-1)!;
  const heldLines = before.standing?.split("Held acts:\n")[1]?.split("\nRead")[0] ?? "";
  assert.equal((heldLines.match(/\(waiting\)/g) ?? []).length, 2);
  for (const question of questions) assert(before.standing?.includes(question));
  const keeperBytes = Buffer.byteLength(before.standing!);
  assertByteCeiling("Live Keeper", keeperBytes, AGENT_BUDGET.roles.questKeeper.standing);
  console.log(`Keeper block with 3 plain asks and 2 held acts: ${keeperBytes} bytes.`);

  const answer = (ask: Ask, choice: object) => rpc("ask.answer", { id: ask.id, version: ask.version, answer: choice });
  async function answerPlain(question: string) {
    const count = calls().length;
    const ask = saved.find(row => row.question === question)!;
    await answer(ask, { action: "option", option: 1 });
    return until("a wake for " + question, async () => {
      const row = calls().slice(count).find(row => row.lastText.includes("\n\nTavern quest "));
      return row && await idle() ? row : undefined;
    });
  }
  const first = await answerPlain(questions[0]);
  assert.notEqual(first.standing, before.standing);
  console.log("Answering one ask refreshed standing without restarting Pi.");
  await bb("thread", "compact", threadId);
  await until("lossy compaction", async () => calls().some(row => row.kind === "summary") && await idle(), 60_000);
  const wake = await answerPlain(questions[1]);
  const check = (row: Call) => {
    assert.equal(row.compacted, true);
    assert.equal(row.historyHasStep, false);
    assert.equal(row.blocks, 1);
    assert.equal(row.recoveryCalls, 0);
    assert.match(row.reply, /src=standing now=\[[^\]]+\] doing: Step 2/);
    assert.match(row.reply, /next=\[[^\]]+\] Step 3/);
    assert.match(row.reply, /dw=dw1: ZETA-9.*note=decision-db: Use SQLite/);
    assert.match(row.reply, /ask=\S+ v1: Which log level/);
    assert.doesNotMatch(row.reply, /Confirm SQLite|Which port/);
  };
  check(wake);
  console.log(`Post-compaction wake: history lost the step, one live block, ${wake.recoveryCalls} recovery calls. ${wake.reply}`);
  await tell("fixture-resume");
  const typed = calls().at(-1)!;
  check(typed);
  assert.equal(typed.standing, wake.standing);
  console.log("A typed message without a wake packet saw the same fresh block.");

  await answer(held, { action: "approve" });
  const used = await until("one fake replay from standing", async () => {
    if (!existsSync(log) || !await idle()) return;
    const act = calls().find(row => row.approvalWake && row.standing?.includes('"timeout":10'));
    return act?.standing;
  });
  assert(used?.includes("repeat the original call exactly once"));
  const executions = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(executions.length, 1);
  assert.deepEqual(executions[0].argv, ["pr", "comment", "42", "--body", "first fixture"]);
  const history = await rpc<{ kind: string }[]>("delivery.history", questId);
  assert.equal(history.filter(row => row.kind === "thread-compacted").length, 1);
  console.log("The approved exact act ran once through fake gh, and compaction was recorded once in history.");
  console.log("PASS: scripted compaction with no recovery calls and no real model or forge requests.");
} finally {
  try { if (project) await bb("project", "delete", project, "--yes", "--json"); }
  finally {
    try { if (lab) await removeLab(scratch, lab); }
    finally {
      if (savedSettings === undefined) rmSync(settings, { force: true });
      else writeFileSync(settings, savedSettings);
      for (const path of [...files, inputPath, cwd, join(agent, "extensions/tavern-lab-guard")]) rmSync(path, { recursive: true, force: true });
    }
  }
}
