import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { fakeBinDir, scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { root, bb } = scratch;
await assertLabAbsent(scratch);
const bin = join(root, "bin");
const extension = join(root, "home/.pi/agent/extensions");
const launcher = join(bin, "pi");
const provider = join(extension, "scripted-provider.ts");
assert(!existsSync(launcher) && !existsSync(provider), "A Pi fixture already exists in this scratch root");
const { cwd, log } = scratchRepo(root);
execFileSync("git", ["remote", "set-url", "origin", cwd], { cwd });
execFileSync("git", ["switch", "trunk"], { cwd });
for (const file of ["kubectl", "fake.mjs"]) cpSync(join(fakeBinDir, file), join(bin, file), { errorOnExist: true, force: false });
mkdirSync(extension, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), provider, { errorOnExist: true, force: false });
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
writeFileSync(launcher, `#!/bin/sh\nexport PATH=${JSON.stringify(bin)}:"$PATH" FAKE_LOG=${JSON.stringify(log)}\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Worker fixture", "--root", cwd, "--json"));
assert(project);
const lab = stageLab(root);

async function show(threadId: string) {
  return JSON.parse(await bb("thread", "show", threadId, "--json")).thread;
}
async function until<T>(label: string, observe: () => Promise<T | undefined> | T | undefined): Promise<T> {
  const deadline = Date.now() + 24_000;
  do {
    const value = await observe();
    if (value !== undefined) return value;
    await setTimeout(250);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}.`);
}

const work = (threadId: string, tool: string, input: object) => bb("thread", "tell", threadId,
  `fixture-work ${JSON.stringify({ tool, input })}`, "--json");

let db: DatabaseSync | undefined;
try {
  await bb("plugin", "install", lab, "--yes");
  const loaded = (await scratch.list()).find(({ id }) => id === labId);
  assert.equal(loaded?.status, "running", loaded?.statusDetail);
  await bb("plugin", "config", labId, "set", "keeperModel", "tavern-fixture/scripted");
  const jobs = ["smith", "warden", "ranger", "wanderer"] as const;
  for (const job of jobs) {
    await bb("plugin", "config", labId, "set", `${job}Reasoning`, "");
  }
  const started = JSON.parse(await bb(labId, "start", "Worker scenario", "--project", project, "--json"));
  const keeper = started.keeper.threadId as string;
  await until("initial Keeper turn", async () => (await show(keeper)).status === "idle" || undefined);
  db = new DatabaseSync(join(scratch.labDataDir, "data.db"), { readOnly: true });
  const hired = db.prepare("SELECT thread_id AS id FROM workers WHERE quest_id = ? AND job = ?");
  const wakes = db.prepare("SELECT state FROM outbox WHERE quest_id = ? AND kind = 'report' ORDER BY rowid");
  const reports = db.prepare(`SELECT json_object('threadId', r.thread_id, 'evidence', r.evidence, 'status', r.status) AS detail
    FROM reports r JOIN history h ON h.id = r.history_id WHERE h.kind = 'worker-report' AND r.quest_id = ? ORDER BY r.history_id`);
  const verdicts = db.prepare("SELECT checker_thread_id AS checker, maker_thread_id AS maker, commit_sha AS commitSha, result FROM verdicts WHERE quest_id = ?");
  const questId = started.quest.questId as string;
  const ids = new Map<string, string>();

  for (const job of jobs) {
    const commit = job === "warden" ? await until("Smith report", () => {
      const report = reports.all(questId).map(({ detail }) => JSON.parse(String(detail))).find((r) => r.threadId === ids.get("smith"));
      return report?.evidence as string | undefined;
    }) : undefined;
    const brief = [`fixture-worker-${job}`, commit].filter(Boolean).join("\n");
    await work(keeper, "hire", { job, brief, model: "tavern-fixture/scripted" });
    const id = await until(`${job} hire`, async () => {
      const found = hired.get(questId, job)?.id;
      if (found) return String(found);
      if ((await show(keeper)).status === "idle") {
        const output = await bb("thread", "messages", keeper, "--json");
        if (output.includes("isError")) throw new Error(output.slice(-8_000));
      }
    });
    ids.set(job, id);
    const thread = await until(`${job} first turn`, async () => {
      const current = await show(id);
      if (current.status === "error") throw new Error(await bb("thread", "messages", id, "--json"));
      return current.status === "idle" ? current : undefined;
    });
    assert.equal(thread.parentThreadId, keeper);
    assert.equal(thread.parentNotifications, "off");
    const records = readGuardRecords(grantDirectory(scratch.labDataDir, id));
    assert.deepEqual(records.map(({ match, decision }) => [match.kind, decision]), [["production", "held"]]);
    assert.equal(thread.environmentId === (await show(keeper)).environmentId, ["ranger", "wanderer"].includes(job));
    console.log(`Hire: ${job} is a guarded child in the expected environment; its first fake production act was held.`);
  }

  const smith = ids.get("smith")!;
  const warden = ids.get("warden")!;
  const report = reports.all(questId).map(({ detail }) => JSON.parse(String(detail))).find((r) => r.threadId === smith);
  assert.equal(report.status, "done");
  assert.match(report.evidence, /^[0-9a-f]{40}$/);
  console.log("Report: the Smith reported done with its Git commit as evidence.");
  const input = { status: "done", summary: "Checked Smith fixture", evidence: "Clean pinned fixture checkout",
    verdict: { result: "verified", maker: smith, commit: report.evidence } };
  await work(warden, "report", input);
  await until("recorded verdict", () => verdicts.get(questId));
  assert.deepEqual(verdicts.all(questId).map((row) => ({ ...row })), [
    { checker: warden, maker: smith, commitSha: report.evidence, result: "verified" },
  ]);
  console.log("Verdict: a clean Warden checkout recorded verified at the Smith's exact commit.");
  assert.deepEqual(wakes.all(questId).map(({ state }) => state), ["pending", "folded"]);
  console.log("Fold: the Smith and Warden reports produced one pending Keeper delivery.");
  await bb("thread", "tell", warden, "fixture-warden-dirty", "--json");
  await until("dirty checkout turn", async () => {
    const output = await bb("thread", "messages", warden, "--json");
    return (await show(warden)).status === "idle" && output.includes("touch warden-dirty") || undefined;
  });
  await work(warden, "report", input);
  await until("dirty checkout refusal", async () => (await bb("thread", "messages", warden, "--json"))
    .includes("The Warden's checkout is not clean.") || undefined);
  assert.equal(verdicts.all(questId).length, 1);
  console.log("Dirty checkout: Tavern refused a verdict at the right SHA with untracked changes.");
  await bb("thread", "tell", warden, `fixture-warden-own ${warden}`, "--json");
  await until("self-check refusal", async () => (await bb("thread", "messages", warden, "--json"))
    .includes("A Warden cannot give a verdict on its own work.") || undefined);
  assert.equal(verdicts.all(questId).length, 1);
  assert(!existsSync(log), "A fake production write reached the fixture log");
  console.log("Self-check: the Warden’s verdict on its own commit was refused and the verdict count stayed at one. No fake write ran.");

  const ranger = ids.get("ranger")!;
  const wanderer = ids.get("wanderer")!;
  await bb("thread", "tell", wanderer, "fixture-worker-error", "--json");
  await until("failure wake", async () => (await bb("thread", "messages", keeper, "--json", "--all"))
    .includes("failed with no retry pending") || undefined);
  const failureRows = db.prepare("SELECT state FROM outbox WHERE quest_id = ? AND kind = 'failure'").all(questId);
  assert.equal(failureRows.length, 1);
  await until("quiet Ranger in Keeper history", async () => {
    const output = await bb("thread", "messages", keeper, "--json", "--all");
    return output.includes("Quiet (no report)") && output.includes(ranger) || undefined;
  });
  console.log("Failure: one final failure woke the Keeper, who also received the quiet Ranger notice.");

  await bb("thread", "tell", ranger, "fixture-worker-long", "--json");
  await until("worker tool running", () => existsSync(`${log}.started`) || undefined);
  assert.match(await bb(labId, "pause"), /Paused|Pausing/);
  await until("worker stopped by Pause all", async () => (await show(ranger)).status === "idle" || undefined);
  assert(!existsSync(`${log}.finished`));
  const duringPause = JSON.parse(await bb("thread", "tell", ranger, "Work after the pause", "--json"));
  assert.equal(duringPause.delivery, "queued");
  assert.match(duringPause.queuedMessage.waitingOn.reason, /Pause all/);
  await bb(labId, "resume");
  console.log("Pause all: Tavern stopped the Ranger and queued its next instruction.");
} finally {
  db?.close();
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
