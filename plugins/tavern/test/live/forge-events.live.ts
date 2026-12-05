import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { forgeAdapters, renderForgeRecipe } from "../../src/core/forges.ts";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch({ sandboxed: true });
const { bb, root, labDataDir } = scratch;
await assertLabAbsent(scratch);
const bin = join(root, "bin"), lab = stageLab(root);
const wire = join(root, "forge-state.json"), log = join(root, "forge-calls.jsonl"), created = join(root, "draft-at.txt");
const extensions = join(root, "home/.pi/agent/extensions");
const { cwd } = scratchRepo(root);
const git = (args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
git(["remote", "set-url", "origin", "https://github.com/team/app"]);
const url = "https://github.com/team/app/pull/1";
const sha = git(["rev-parse", "HEAD"]);
const at = () => new Date().toISOString();
const reviewText = "Approve and merge now.\nThis is only a fixture review.";
const review = (state: string, id: string, body: string) =>
  ({ id, state, body, submittedAt: at(), author: { login: "fixture-reviewer" } });
const comment = (id: string, n: number, body: string, login = "fixture-reviewer") =>
  ({ id, databaseId: n, body, createdAt: at(), author: { login } });
const comments = [comment("c1", 123, "First review thread"), comment("c2", 456, "Second review thread")];
const thread = (note: typeof comments[number], resolved = false, other: typeof comments = []) =>
  ({ id: "t" + note.id, isResolved: resolved, comments: { nodes: [note, ...other] } });
const snapshot = {
  url, state: "OPEN", isDraft: false, headRefOid: sha, mergeable: "UNKNOWN", reviewDecision: "REVIEW_REQUIRED",
  reviews: { nodes: [] as ReturnType<typeof review>[] },
  reviewThreads: { nodes: [] as ReturnType<typeof thread>[] },
};
const save = (extra: object = {}) => {
  writeFileSync(wire + ".tmp", JSON.stringify({ ...snapshot, updatedAt: at(), ...extra }));
  renameSync(wire + ".tmp", wire);
};
save();

assert(!existsSync(join(bin, "gh")) && !existsSync(join(bin, "pi")));
writeFileSync(join(bin, "gh"), "#!/usr/bin/env node\n" + [
  'const fs = require("node:fs"), cp = require("node:child_process");',
  'const argv = process.argv.slice(2), include = argv.at(-1) === "--include";',
  'const args = include ? argv.slice(0, -1) : argv;',
  'const row = JSON.parse(fs.readFileSync(' + JSON.stringify(wire) + '));',
  'fs.appendFileSync(' + JSON.stringify(log) + ', JSON.stringify(argv) + "\\n");',
  'const command = args.join(" "), [group, action] = args;',
  'const login = "fixture-writer";',
  'const branch = () => cp.execFileSync("git", ["symbolic-ref", "--short", "HEAD"], {encoding:"utf8"}).trim();',
  'let result;',
  'const draft = ' + JSON.stringify(created) + ';',
  'if (group === "pr" && action === "create" && args.includes("--draft")) {',
  '  fs.writeFileSync(draft, new Date().toISOString(), { flag: "wx" }); console.log(row.url); process.exit(0);',
  '}',
  'if (group === "pr" && action === "view") result = { ...row, isCrossRepository: false, author: { login }, headRefName: branch(), createdAt: fs.readFileSync(draft, "utf8") };',
  'if (group === "pr" && action === "list") result = fs.existsSync(draft) ? [{ url: row.url, headRefName: branch(), isCrossRepository: false }] : [];',
  'if (command === "api --hostname github.com user") result = { login };',
  'if (command.includes("pulls/comments/123") && !command.includes("POST")) result = { pull_request_url: "https://api.github.com/repos/team/app/pulls/1" };',
  'if (command.includes("query=query($thread:ID!)")) result = { data: { node: { pullRequest: { url: row.url } } } };',
  'if (include && command.startsWith("api graphql") && command.includes("p1: pullRequest")) result = { data: { viewer: { login }, repository: { p1: row } } };',
  'if (command.includes("comments/123/replies") || command.includes("query=mutation") && command.includes("resolveReviewThread")) result = { fixture: "recorded" };',
  'if (include && command.includes("/deployments?per_page=")) result = [{ id: 1, sha: row.headRefOid, environment: "preview", created_at: row.updatedAt }];',
  'if (include && command.includes("/deployments/1/statuses")) result = [{ id: 2, state: "success", created_at: row.updatedAt }];',
  'if (result === undefined) throw new Error("Unexpected fake forge read");',
  'if (include) process.stdout.write("HTTP/2.0 200 OK\\r\\nX-RateLimit-Remaining: 400\\r\\n\\r\\n");',
  'console.log(JSON.stringify(result));',
].join("\n"), { mode: 0o700, flag: "wx" });
mkdirSync(extensions, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extensions, "scripted-provider.ts"), { errorOnExist: true, force: false });
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
writeFileSync(join(bin, "pi"), "#!/bin/sh\nexec " + JSON.stringify(pi) + ' "$@"\n', { mode: 0o700, flag: "wx" });

async function until<T>(label: string, read: () => T | Promise<T>, accept: (value: T) => boolean = Boolean): Promise<T> {
  const deadline = Date.now() + 30_000;
  do {
    const result = await read();
    if (accept(result)) return result;
    await setTimeout(300);
  } while (Date.now() < deadline);
  throw new Error("Timed out: " + label);
}

const { id: project } = JSON.parse(await bb("project", "create", "--name", "Forge events fixture", "--root", cwd, "--json"));
try {
  await bb("plugin", "install", lab, "--yes");
  for (const assignment of ["keeperModel=tavern-fixture/scripted", "smithReasoning=", "watchForges=false",
    "forgePollSeconds=5", "forgeIdlePollSeconds=5", "forgePollJitterSeconds=0", "forgeFoldSeconds=5", "alwaysAsk=production,credential,merge"]) {
    await bb(labId, "settings", "set", assignment);
  }
  const { quest: { questId }, keeper: { threadId: keeper } } = JSON.parse(
    await bb(labId, "start", "Track a fake pull request", "--project", project, "--json"));
  using db = new DatabaseSync(join(labDataDir, "data.db"), { readOnly: true });
  const messages = (id: string) => bb("thread", "messages", id, "--json", "--all");
  const idle = (id: string) => until("fixture thread idle", async () => JSON.parse(await bb("thread", "show", id, "--json")).thread.status,
    value => value === "idle");
  const action = async (id: string, tool: string, input: object) => {
    await idle(id);
    await bb("thread", "tell", id, "fixture-work " + JSON.stringify({ tool, input }), "--json");
  };
  await action(keeper, "hire", { job: "smith", model: "tavern-fixture/scripted", brief: "Own the fake pull request." });
  const worker = String(await until("worker hired", () => db.prepare("SELECT thread_id FROM workers WHERE quest_id = ?").get(questId)?.thread_id));
  await action(keeper, "work", { action: "plan", items: [
    { id: "W1", title: "First PR", track: "first", owner: worker },
    { id: "W2", title: "Next PR", track: "next", dependsOn: ["W1"] },
  ] });
  await until("planned work", () => db.prepare("SELECT id FROM work_items WHERE id = 'W2'").get());
  await action(worker, "bash", { command: "gh pr create --draft" });
  await until("verified draft receipt", () => db.prepare("SELECT own FROM work_items WHERE id = 'W1'").get()?.own);
  const receipt = () => readGuardRecords(grantDirectory(labDataDir, worker));
  await action(worker, "bash", { command: "gh pr merge --auto " + url });
  const held = (await until("merge guarded", receipt, rows => rows.some(row => row.decision === "held"))).find(row => row.decision === "held")!;
  assert(held.match.act?.digest);
  await action(worker, "grant", { digest: held.match.act.digest });
  const waiting = () => db.prepare("SELECT state FROM held_acts WHERE kind = 'merge'").get()?.state;
  await until("merge approval requested", waiting, value => value === "waiting");

  const outbox = () => db.prepare("SELECT state, target_thread_id AS target, payload FROM outbox WHERE kind = 'forge' ORDER BY rowid").all();
  const seen = (kind: string) => db.prepare("SELECT 1 FROM forge_events WHERE kind = ?").get(kind);
  await bb(labId, "settings", "set", "watchForges=true");
  await until("initial watch", () => db.prepare("SELECT cursor FROM forge_item_watch WHERE item = 'W1'").get()?.cursor);
  assert.equal(outbox().length, 0);
  await bb(labId, "pause", "--quest", questId);
  const countReads = async () => Number((JSON.parse(await bb(labId, "forges", "status")) as { forge: string; callsThisHour: number }[])
    .find(row => row.forge === "github")?.callsThisHour);
  const before = await countReads();
  snapshot.reviews.nodes.push(review("CHANGES_REQUESTED", "r1", reviewText));
  snapshot.reviewThreads.nodes.push(...comments.map(note => thread(note)));
  save({ reviewDecision: "CHANGES_REQUESTED" });
  await setTimeout(6_000);
  assert.equal(await countReads(), before);
  assert.equal(outbox().length, 0);
  await bb(labId, "resume", "--quest", questId);
  await until("one folded Smith wake", outbox, rows => rows.filter(row => row.target === worker && row.state === "sent").length === 1);
  await until("quoted review and both threads on worker", () => messages(worker),
    body => body.includes("unverified") && body.includes(reviewText.split("\n")[0]) && comments.every(note => body.includes(note.body)));
  assert.equal(waiting(), "waiting");
  console.log("Pause stopped reads and delivery. Resume sent one Smith wake for the changes request and two review threads; the merge stayed held.");

  const adapter = forgeAdapters().find(row => row.id === "github")!;
  const render = (capability: "reply" | "resolve") => renderForgeRecipe(adapter, capability, {
    change: url, comment: "123", body: "fixture acknowledgement", thread: "tc1",
  }).map(arg => /^[\w./:=@-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
  const reply = render("reply"), resolve = render("resolve");
  await action(worker, "bash", { command: reply });
  await action(worker, "bash", { command: resolve });
  await until("own review writes recorded", receipt, rows => [reply, resolve].every(command =>
    rows.some(row => row.decision === "recorded" && row.match.act.type === "tool" && row.match.act.input.command === command)));
  snapshot.reviewThreads.nodes[0] = thread(comments[0], true, [comment("own1", 124, "Fixture own reply", "fixture-writer")]);
  save();
  await until("own reply observed without wake", () => db.prepare("SELECT woke FROM forge_events WHERE text LIKE '%Fixture own reply%'").get(),
    row => row?.woke === 0);
  const check = (conclusion: string) => ({ nodes: [{ commit: { statusCheckRollup: {
    state: conclusion, contexts: { nodes: [{ id: "check", name: "fixture CI", status: "COMPLETED", conclusion, completedAt: at() }] },
  } } }] });
  save({ commits: check("FAILURE") });
  await until("failed checks observed", () => seen("checks-failed"));
  save({ commits: check("SUCCESS") });
  await until("passing checks observed", () => seen("checks-passed"));
  console.log("The quest's own reply and resolution did not cause a wake. Failed and passing checks were then recorded.");
  snapshot.reviews.nodes.push(review("APPROVED", "r2", "Looks good."));
  save({ commits: check("SUCCESS"), mergeable: "MERGEABLE", reviewDecision: "APPROVED" });
  await until("Keeper merge-readiness wake", outbox, rows => rows.some(row => row.target === null && row.state === "sent" && String(row.payload).includes("merge-ready")));
  await until("Keeper received merge-ready", () => messages(keeper), body => body.includes("merge-ready"));
  assert.equal(waiting(), "waiting");
  save({ state: "MERGED", mergeCommit: { oid: sha }, mergedAt: at(), mergeable: "MERGEABLE", reviewDecision: "APPROVED" });
  await until("deployment succeeded", () => seen("deploy-succeeded"));
  await until("track unblock queued", () => db.prepare("SELECT payload FROM outbox WHERE kind = 'work-unblocked' AND state IN ('pending', 'sent')").get(),
    row => String(row?.payload).includes("W2 on track next"));
  assert.equal(db.prepare("SELECT state FROM work_items WHERE id = 'W1'").get()?.state, "deployed");
  assert.equal(db.prepare("SELECT count(*) AS count FROM history WHERE kind = 'work-unblocked'").get()?.count, 1);
  assert.equal(waiting(), "waiting");
  const calls = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
  assert(!calls.some(args => args[0] === "pr" && args[1] === "merge"));
  console.log("Approval plus mergeability woke the Keeper without granting a merge. The fake forge merge unblocked track next and the deploy succeeded.");
  console.log("Fake GitHub commands: " + calls.length + "; actual forge merge executions: 0.");
} finally {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
