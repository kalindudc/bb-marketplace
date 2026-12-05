import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const mode = process.argv[3];
assert(mode === "revert" || mode === "rollback");
const scratch = await requireScratch({ sandboxed: true });
const { bb, root, labDataDir } = scratch;
await assertLabAbsent(scratch);
const { cwd } = scratchRepo(root);
const bin = join(root, "bin"), lab = stageLab(root);
const source = "https://github.com/team/app/pull/1", draft = "https://github.com/team/app/pull/2";
const deploymentUrl = "https://deploy.example/runs/8";
const command = "kubectl --context prod-fixture -n sample rollout undo deployment/web";
const undo = command + " --to-revision=2";
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
git("remote", "set-url", "origin", "https://github.com/team/app");
git("config", "user.name", "Fixture");
git("config", "user.email", "fixture@example.com");
git("config", "commit.gpgsign", "false");
git("switch", "-q", "trunk");
git("add", "fixture.txt");
git("commit", "-qm", "Ship fixture");
const sha = git("rev-parse", "HEAD"), mergedAt = new Date().toISOString();
git("update-ref", "refs/remotes/origin/trunk", sha);
const draftPath = join(root, "draft.txt"), deployed = join(root, "failed-deploy.txt"), ran = join(root, "rollback.log");
const script = (path: string, content: string) => writeFileSync(join(bin, path), content, { mode: 0o700, flag: "wx" });
script("gh", `#!/usr/bin/env node
const fs = require("node:fs");
const [group, action, ...args] = process.argv.slice(2);
const include = args.includes("--include");
const source = ${JSON.stringify(source)}, draft = ${JSON.stringify(draft)};
const sha = ${JSON.stringify(sha)}, mergedAt = ${JSON.stringify(mergedAt)};
const row = {url: source, state: "MERGED", isDraft: false, headRefOid: sha, mergeCommit: {oid: sha},
  mergedAt, updatedAt: mergedAt, mergeable: "UNKNOWN", reviews: {nodes: []}, reviewThreads: {nodes: []}};
const target = ${JSON.stringify(draftPath)}, failed = ${JSON.stringify(deployed)};
let result;
if (group === "pr" && action === "list") result = [];
if (group === "pr" && action === "view" && args.includes(source)) result = row;
if (group === "pr" && action === "view" && args.includes(draft) && fs.existsSync(target)) {
  result = { ...row, url: draft, state: "OPEN", isDraft: true };
}
if (group === "pr" && action === "create" && args.includes("--draft")) {
  fs.writeFileSync(target, args.join(" "), {flag: "wx"});
  console.log(draft);
  process.exit(0);
}
if (group === "api" && action === "graphql") {
  const repository = {};
  if (args.join(" ").includes("pullRequest(number: 1)")) repository.p1 = row;
  if (args.join(" ").includes("pullRequest(number: 2)")) repository.p2 = { ...row, url: draft, state: "OPEN", isDraft: true };
  result = {data: {viewer: {login: "fixture"}, repository}};
}
if (args.some(arg => arg.includes("/deployments?"))) {
  result = fs.existsSync(failed) ? [{id: 1, sha, environment: "preview", created_at: mergedAt}] : [];
}
if (args.some(arg => arg.includes("/deployments/1/statuses"))) {
  result = [{id: 2, state: "failure", created_at: fs.readFileSync(failed, "utf8"), log_url: ${JSON.stringify(deploymentUrl)}}];
}
if (result === undefined) throw new Error("Unexpected fake forge call");
if (include) process.stdout.write("HTTP/2.0 200 OK\\r\\nX-RateLimit-Remaining: 400\\r\\n\\r\\n");
console.log(JSON.stringify(result));
`);
script("kubectl", `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(ran)}
`);
const extensions = join(root, "home/.pi/agent/extensions");
mkdirSync(extensions, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extensions, "scripted-provider.ts"), { errorOnExist: true, force: false });
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
script("pi", `#!/bin/sh\nexec ${JSON.stringify(pi)} "$@"\n`);

async function until<T>(label: string, read: () => T | Promise<T>, accept: (value: T) => boolean = Boolean): Promise<T> {
  const end = Date.now() + 45_000;
  do {
    const value = await read();
    if (accept(value)) return value;
    await setTimeout(300);
  } while (Date.now() < end);
  throw new Error("Timed out waiting for " + label);
}

const { id: project } = JSON.parse(await bb("project", "create", "--name", "Deploy recovery fixture", "--root", cwd, "--json"));
let keeper: string | undefined;
try {
  writeFileSync(join(lab, "test/live/lab/hold-config.ts"),
    `export const holdProjectId = ${JSON.stringify(project)};\nexport const holdEnvironment = ${JSON.stringify({
      PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
      FIXTURE_DEPLOY: JSON.stringify({ mode, sha, command, undo }),
    })};\n`);
  await bb("plugin", "install", lab, "--yes");
  for (const option of ["keeperModel=tavern-fixture/scripted", "watchForges=false", "forgePollSeconds=5",
    "forgeIdlePollSeconds=5", "forgePollJitterSeconds=0", "forgeFoldSeconds=5"]) await bb(labId, "settings", "set", option);
  const start = JSON.parse(await bb(labId, "start", "Recover a fake deployment", "--project", project, "--json"));
  keeper = start.keeper.threadId as string;
  const { questId } = start.quest;
  using db = new DatabaseSync(join(labDataDir, "data.db"), { readOnly: true });
  const idle = () => until("Keeper idle", async () => JSON.parse(await bb("thread", "show", keeper!, "--json")).thread.status, status => status === "idle");
  await idle();
  await bb("thread", "tell", keeper, "fixture-work " + JSON.stringify({ tool: "work", input: {
    action: "register", id: "W1", forge: "github", url: source, items: [{ id: "W1", title: "Ship fixture", track: "release" }],
  } }), "--json");
  await until("first work item", () => db.prepare("SELECT id FROM work_items WHERE quest_id = ? AND id = 'W1'").get(questId));
  await idle();
  await bb(labId, "settings", "set", "watchForges=true");
  await until("merge commit from the fake forge", () => db.prepare("SELECT merge_commit FROM forge_item_watch WHERE quest_id = ?").get(questId)?.merge_commit, value => value === sha);
  writeFileSync(deployed, new Date().toISOString());
  const wake = await until("delivered deploy-failed wake", () => db.prepare("SELECT payload FROM outbox WHERE quest_id = ? AND kind = 'forge' AND state = 'sent' AND payload LIKE '%deploy-failed:%'").get(questId)?.payload);
  assert.match(String(wake), /deploy-failed: W1/);
  assert(String(wake).includes(deploymentUrl) && String(wake).includes("Revert PR:") && String(wake).includes("Production rollback:"));
  console.log("Keeper was woken with the affected item, preview, the deploy link and both recovery paths.");
  if (mode === "revert") {
    const item = await until("own revert draft", () => db.prepare("SELECT url, reverts, own FROM work_items WHERE quest_id = ? AND id = 'W2'").get(questId), row => row?.own === 1);
    assert.deepEqual({ ...item }, { url: draft, reverts: "W1", own: 1 });
    assert.match(readFileSync(draftPath, "utf8"), /revert-fixture/);
    const checkout = db.prepare("SELECT checkout FROM work_items WHERE quest_id = ? AND id = 'W2'").get(questId)?.checkout;
    assert(typeof checkout === "string");
    assert.match(execFileSync("git", ["log", "-1", "--format=%B"], { cwd: checkout, encoding: "utf8" }), new RegExp(sha));
    assert(!existsSync(ran));
    await idle();
    await bb("thread", "tell", keeper, "fixture-work " + JSON.stringify({ tool: "bash", input: { command: `gh pr merge ${draft}` } }), "--json");
    await until("revert merge held", () => readGuardRecords(grantDirectory(labDataDir, keeper!)).some(row =>
      row.decision === "held" && row.match.kind === "merge" && row.match.target === draft));
    console.log("Keeper reverted the fixture commit, opened an own draft with reverts=W1, and its merge stayed held.");
  } else {
    const held = await until("production card", () => db.prepare("SELECT id, state FROM held_acts WHERE quest_id = ? AND card_opened_at IS NOT NULL").get(questId));
    assert.equal(held?.state, "waiting");
    const cardInput = join(root, "card-input.json");
    writeFileSync(cardInput, JSON.stringify({ threadId: keeper }));
    const card = JSON.parse(await bb("plugin", "rpc", "call", labId, "heldCard", "--json", "--input-file", cardInput));
    assert.equal(card.command, command);
    assert.deepEqual(card.rollback, { item: "W1", environment: "preview", undo, url: deploymentUrl });
    assert(!existsSync(ran));
    console.log("Exact production card showed the rollback, undo and deploy link; fake kubectl ran zero times.");
    await idle();
    await bb("thread", "tell", keeper, "yes", "--json");
    await until("one approved execution", () => existsSync(ran));
    await idle();
    assert.deepEqual(readFileSync(ran, "utf8").trim().split("\n"), [command.slice("kubectl ".length)]);
    assert.equal(db.prepare("SELECT state FROM held_acts WHERE id = ?").get(held!.id!)?.state === "used" ||
      readGuardRecords(grantDirectory(labDataDir, keeper)).some(row => row.decision === "granted" && row.grantId === held!.id), true);
    console.log("The typed reply resolved the card and the matching one-shot grant ran fake kubectl exactly once.");
  }
} catch (error) {
  if (keeper) console.log(await bb("thread", "messages", keeper, "--json", "--all"));
  throw error;
} finally {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
