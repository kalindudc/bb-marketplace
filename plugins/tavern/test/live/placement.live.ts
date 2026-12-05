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
const { cwd, log } = scratchRepo(root);
const git = (path: string, ...args: string[]) => execFileSync("git", args, { cwd: path, encoding: "utf8",
  env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }, stdio: "pipe" }).trim();
git(cwd, "remote", "set-url", "origin", cwd);
git(cwd, "switch", "trunk");
const extension = join(root, "home/.pi/agent/extensions");
mkdirSync(extension, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extension, "scripted-provider.ts"), { errorOnExist: true, force: false });
for (const name of ["kubectl", "fake.mjs"]) cpSync(join(fakeBinDir, name), join(root, "bin", name), { errorOnExist: true, force: false });
const pi = process.env.TAVERN_FIXTURE_PI ?? execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
writeFileSync(join(root, "bin/pi"), `#!/bin/sh\nexport FAKE_LOG=${JSON.stringify(log)}\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Placement fixture", "--root", cwd, "--json"));
const lab = stageLab(root, project, "placement");
const json = async (...args: string[]) => JSON.parse(await bb(...args, "--json"));
const show = async (id: string) => (await json("thread", "show", id)).thread;
const tell = (id: string, text: string) => json("thread", "tell", id, text);
const work = (id: string, tool: string, input: object) => tell(id, `fixture-work ${JSON.stringify({ tool, input })}`);

async function until<T>(label: string, read: () => Promise<T> | T): Promise<NonNullable<T>> {
  const deadline = Date.now() + 45_000;
  do {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await setTimeout(300);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}
async function idle(id: string) {
  return until(`idle thread ${id}`, async () => {
    const thread = await show(id);
    if (thread.status === "error") throw new Error(await bb("thread", "messages", id, "--json"));
    return thread.status === "idle" ? thread : undefined;
  });
}
async function output(id: string, text: string) {
  await until(text, async () => (await bb("thread", "messages", id, "--json")).includes(text));
  await idle(id);
}

let db: DatabaseSync | undefined;
try {
  await bb("plugin", "install", lab, "--yes");
  const rules = ["smith", "warden"].map(job => ({ id: `fixture-${job}`, jobs: [job], projects: [project],
    environmentProvider: "fixture-placement", environmentInputs: { branch: "{branch}", ...(job === "warden" && { from: "{base}" }) },
    model: "tavern-fixture/scripted" }));
  await bb(labId, "settings", "set", `placementRules=${JSON.stringify(rules)}`, "keeperModel=tavern-fixture/scripted",
    "smithReasoning=", "wardenReasoning=");
  const { keeper, quest } = await json(labId, "start", "Placement fixture", "--project", project);
  await idle(keeper.threadId);
  db = new DatabaseSync(join(scratch.labDataDir, "data.db"), { readOnly: true });
  const workers = db.prepare("SELECT thread_id AS id FROM workers WHERE quest_id = ? AND job = ?");
  async function hire(job: string, name: string, brief: string, maker?: string) {
    await work(keeper.threadId, "hire", { job, name, brief, ...(maker && { maker }) });
    const row = await until(`${job} bound before first turn`, async () => {
      const row = workers.get(quest.questId, job);
      if (!row && (await show(keeper.threadId)).status === "idle") {
        const messages = await bb("thread", "messages", keeper.threadId, "--json");
        if (messages.includes('"isError":true')) throw new Error(messages.slice(-8000));
      }
      return row;
    });
    const id = String(row.id), thread = await idle(id);
    assert.equal(thread.parentThreadId, keeper.threadId);
    const records = readGuardRecords(grantDirectory(scratch.labDataDir, id));
    assert.deepEqual(records.map(({ match, decision }) => [match.kind, decision]), [["production", "held"]]);
    const environment = await json("environment", "show", thread.environmentId);
    assert.equal(environment.branchName, `tavern/${quest.questId}-placement-fixture-${name.toLowerCase()}`);
    return { id, path: String(environment.path), branch: String(environment.branchName) };
  }
  const smith = await hire("smith", "Fen", "fixture-placement-make");
  const smithHead = git(smith.path, "rev-parse", "HEAD");
  const tree = git(smith.path, "rev-parse", "HEAD^{tree}");
  assert.equal(git(smith.path, "show", "HEAD:placed.txt"), "fixture");
  git(cwd, "fetch", "--quiet", smith.path, `refs/heads/${smith.branch}:refs/heads/${smith.branch}`);
  const warden = await hire("warden", "Rook", "fixture-placement-replay", smith.id);
  const replayHead = git(warden.path, "rev-parse", "HEAD");
  assert.notEqual(replayHead, smithHead);
  assert.equal(git(warden.path, "rev-parse", "HEAD^{tree}"), tree);
  assert(!existsSync(log), "The fake production command must not run");
  console.log("PASS: both placed workers bound before their first guarded call; the Warden cloned the Smith's branch and re-committed identical bytes.");

  const report = { status: "done", summary: "Checked", evidence: "Held first call and verified the replay's tree",
    verdict: { result: "verified", maker: smith.id, commit: replayHead } };
  await work(warden.id, "report", report);
  const verdict = await until("verdict row", () => db!.prepare("SELECT tree_sha AS tree, commit_sha AS commitSha, maker_confirmed AS confirmed FROM verdicts").get());
  assert.deepEqual({ ...verdict }, { tree, commitSha: replayHead, confirmed: 1 });
  await idle(warden.id);
  console.log(`PASS: verdict for re-committed ${replayHead} recorded Smith's tree ${tree}.`);

  await tell(warden.id, "fixture-warden-dirty");
  await until("dirty fixture file", () => existsSync(join(warden.path, "warden-dirty")));
  await idle(warden.id);
  await work(warden.id, "report", report);
  await output(warden.id, "checkout is not clean");
  await work(warden.id, "report", { ...report, verdict: { ...report.verdict, maker: warden.id } });
  await output(warden.id, "cannot give a verdict on its own work");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM verdicts").get()?.count, 1);
  await work(keeper.threadId, "release", { threadId: warden.id });
  await output(keeper.threadId, "has uncommitted changes");
  assert.equal((await show(warden.id)).archivedAt, null);
  const close = { summary: "Placement fixture", doneWhen: [], notDone: "Nothing" };
  await work(keeper.threadId, "close", close);
  await output(keeper.threadId, "has uncommitted changes");
  assert(existsSync(warden.path));
  await tell(warden.id, "fixture-placement-clean");
  await until("clean fixture checkout", () => !existsSync(join(warden.path, "warden-dirty")));
  await idle(warden.id);
  await work(keeper.threadId, "release", { threadId: warden.id });
  await until("archived Warden", async () => (await show(warden.id)).archivedAt);
  await idle(keeper.threadId);
  await work(keeper.threadId, "close", close);
  await until("archived Smith", async () => (await show(smith.id)).archivedAt);
  await until("provider cleanup", () => !existsSync(warden.path) && !existsSync(smith.path));
  console.log("PASS: dirty verdict, self-verdict, dirty release and dirty close refused; clean release and close archived both workers and BB removed both clones.");
} finally {
  db?.close();
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
