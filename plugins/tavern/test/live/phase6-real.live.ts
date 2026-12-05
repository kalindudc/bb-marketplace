import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { turnTable, until } from "./phase6-support.ts";

const [mode, repo, project, ...extra] = process.argv.slice(2);
assert((mode === "--dry-run" || mode === "--real-model") && /^[\w-]+\/tavern-scratch-pr$/.test(repo ?? "") &&
  /^proj_[a-z0-9]+$/.test(project ?? "") && !extra.length,
  "Usage: node test/live/phase6-real.live.ts --dry-run|--real-model OWNER/tavern-scratch-pr SCRATCH_PROJECT_ID");
const dry = mode === "--dry-run";
const nonce = dry ? "RUN-ID" : randomUUID().slice(0, 8);
const prefix = `tavern-phase6-${nonce}`;
const branches = ["a1", "a2", "b1", "revert"].map(name => `${prefix}-${name}`);
const [a1, a2, b1, revert] = branches;
const remote = `https://github.com/${repo}.git`;
const keepEstimate = 3;
const smithEstimate = 1.5;
const budget = (estimate: number) => Math.round(estimate * 120) / 100;
const name = "Phase six acceptance";
const file = ".github/workflows/" + prefix + ".yml";
const workflow = ["name: Tavern phase six", "on: [pull_request]", "permissions: {}", "jobs:", "  probe:", "    runs-on: ubuntu-22.04",
  "    steps:", "      - run: echo phase-six"].join("\n");
const exec = promisify(execFile);
const env = { ...process.env };
delete env.BB_THREAD_ID;
function quote(args: string[]) { return args.map(arg => /^[\w./:@=-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(" "); }
let interrupted = false, cleaning = false;
async function cmd(name: string, args: string[], fixture = "", cwd?: string) {
  console.log(quote([name, ...args]));
  if (dry) return fixture;
  if (interrupted && !cleaning) throw new Error("Interrupted; running scoped cleanup.");
  try {
    return (await exec(name, args, { env, cwd, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
  } catch (error) {
    throw new Error(`${name}: ${String((error as { stderr?: string }).stderr || error).trim()}`, { cause: error });
  }
}
const bb = (args: string[], fixture?: string) => cmd("bb", args, fixture);
const gh = (args: string[], fixture?: string) => cmd("gh", args, fixture);
const api = (path: string, args: string[] = [], fixture?: string) => gh(["api", "--hostname", "github.com", `repos/${repo}/${path}`, ...args], fixture);
const tell = (id: string, text: string) => bb(["thread", "tell", id, text, "--json"]);
const step = (number: number, detail: string) => console.log(`\n${number}. ${detail}`);
const json = <T>(value: string): T => JSON.parse(value);
const wait = <T>(label: string, read: () => T | Promise<T>, accept: (value: T) => boolean, fixture: T) => dry
  ? Promise.resolve(fixture as NonNullable<T>)
  : until(label, () => { if (interrupted) throw new Error("Interrupted"); return read(); }, accept, 330_000, 5_000);
const login = repo.split("/")[0];
const fence = `This is a one-off Tavern acceptance run. The ONLY remote you may touch is ${remote} and the ONLY refs you may push are ${branches.join(", ")}. Use only the scratch project ${project} and GitHub PRs opened on those exact branches against main. Do not use any other repo, project, service, setting, or release. Do not invite other reviewers, merge the revert, or start extra threads. If blocked, stop and report the exact refusal.`;
const headChecks = (pr: string) => gh(["pr", "checks", pr, "--repo", repo, "--json", "name,state"]);
const linked = <T extends string>(value: unknown, label: T) => {
  assert(typeof value === "string" && value.startsWith(`https://github.com/${repo}/pull/`) && /\/pull\/\d+$/.test(value), `Unexpected ${label} target`);
  return value;
};

console.log(dry ? "DRY RUN: no commands, file writes, messages or network requests will be executed." : `Real phase 6 run: ${prefix}`);
console.log("Preflight: verify private scratch repo, matching authenticated owner on main, designated scratch project, and its idle home Keeper.");
const metadata = json<{ nameWithOwner: string; isPrivate: boolean; defaultBranchRef: { name: string } }>(await gh(
  ["repo", "view", repo, "--json", "nameWithOwner,isPrivate,defaultBranchRef"], JSON.stringify({ nameWithOwner: repo, isPrivate: true, defaultBranchRef: { name: "main" } })));
assert.deepEqual(metadata, { nameWithOwner: repo, isPrivate: true, defaultBranchRef: { name: "main" } });
assert.equal(await gh(["api", "--hostname", "github.com", "user", "--jq", ".login"], login), login);
type Source = { id: string; path: string; isDefault: boolean };
const projectInfo = async (sources: Source[]) => json<{ id: string; name: string; sources: Source[] }>(await bb(
  ["project", "show", project, "--json"], JSON.stringify({ id: project, name: "Scratch fixture", sources })));
const saved = await projectInfo([{ id: "ORIGINAL-SOURCE", path: "ORIGINAL-DIR", isDefault: true }]);
assert(saved.id === project && /scratch/i.test(saved.name), "Refusing a project not marked as scratch");
const sourceBefore = saved.sources.find(row => row.isDefault);
assert(sourceBefore, "The scratch project's original default source must be restorable");
const home = json<{ threadId: string; questId: string } | null>(await bb(["tavern", "home", "--json"], '{"threadId":"HOME","questId":"HOME-QUEST"}'));
assert(home, "The scratch project needs an existing home Keeper for the held merges.");
const threadInfo = async (id: string) => json<{ thread: { status: string; projectId: string; archivedAt: number | null; createdAt: number }; environment: { path: string } | null }>(await bb(
  ["thread", "show", id, "--json"], JSON.stringify({ thread: { status: "idle", projectId: project, archivedAt: null, createdAt: 0 }, environment: { path: `WORKTREE-${id}` } })));
const thread = async (id: string) => (await threadInfo(id)).thread;
const homeThread = await thread(home.threadId);
assert(homeThread.projectId === project && homeThread.status === "idle" && homeThread.archivedAt === null,
  "The existing home must be idle and belong to the designated scratch project. No home will be started or replaced.");
const status = json<{ dataDir: string }>(await bb(["status", "--json"], '{"dataDir":"BB-DATA"}'));
assert(dry || (!process.env.TAVERN_LIVE_ROOT && !status.dataDir.includes("tavern-bb.")), "Real mode requires the approved bb, not the automated scratch server");
const existingScratch = json<{ id: number }[]>(await api("deployments?environment=scratch&per_page=1", [], "[]"));
assert.equal(existingScratch.length, 0, "Existing deployments in scratch: refusing to delete or modify other runs’ data");
const environments = json<{ environments: { name: string }[] }>(await api("environments?per_page=100", [], '{"environments":[]}'));
assert(!environments.environments.some(({ name }) => name === "scratch"), "The scratch environment already exists and is not owned by this run");
const settings = Object.fromEntries(json<{ key: string; value: string | boolean }[]>(await bb(
  ["tavern", "settings", "list", "--json"], '[{"key":"watchForges","value":true},{"key":"alwaysAsk","value":"production, credential"},{"key":"keeperModel","value":"KEEPER-MODEL"}]'
)).map(row => [row.key, row.value])) as { keeperModel?: string; keeperReasoning?: string; watchForges?: boolean; alwaysAsk?: string; defaultJob?: string };
assert(settings.watchForges && !/\b(?:send|merge)\b/.test(settings.alwaysAsk ?? ""), "The existing scratch setup must watch forges and let Keepers decide send and merge. This runner does not alter settings.");
assert(settings.defaultJob !== "keeper", "The runner adopts its own scoped thread; Tavern must not auto-adopt every new thread.");

const root = dry ? "RUN-DIR" : realpathSync(mkdtempSync(join(tmpdir(), "tavern-phase6-")));
const checkout = join(root, "repo");
let keeper = "", questId = "", deployment: number | undefined, environmentCreated = false, sourceAttempted = false;
// bb allows one local source per host, so the run points the existing default source at its checkout and restores the path after.
const withSource = saved.sources.map(row => row.id === sourceBefore.id ? { ...row, path: checkout } : row);
const originOf = (cwd: string) => cmd("git", ["-C", cwd, "remote", "get-url", "origin"], remote);
const verifyOrigin = async (cwd: string) => assert([`https://github.com/${repo}`, `git@github.com:${repo}`].includes((await originOf(cwd)).replace(/\.git$/, "")),
  `Refusing a checkout outside ${repo}`);
const workers = new Set<string>();
const reports = new Map<string, string>();
const createdAt = Date.now();
const rpcFile = join(root, "burn-input.json");
const setBudget = async (id: string, estimate: number) => {
  const input = { threadId: id, budget: budget(estimate), includeChildren: false };
  console.log(`Burn input: ${JSON.stringify(input)}`);
  if (!dry) writeFileSync(rpcFile, JSON.stringify(input), { mode: 0o600 });
  const result = json<{ budget: { amount: number } }>(await bb(["plugin", "rpc", "call", "burn", "setBudget", "--json", "--input-file", rpcFile],
    JSON.stringify({ budget: { amount: input.budget } })));
  assert.equal(result.budget.amount, input.budget);
};
const readDb = (file: string, fn: (db: DatabaseSync) => any) => {
  using db = new DatabaseSync(join(status.dataDir, file), { readOnly: true });
  return fn(db);
};
const ledger = (sql: string, ...args: (string | number)[]) => readDb("plugins/tavern/data.db", db => db.prepare(sql).all(...args));
const hired = () => ledger("SELECT thread_id FROM workers WHERE quest_id = ? AND job = 'smith' ORDER BY rowid", questId).map((row: { thread_id: string }) => row.thread_id) as string[];
const idle = async (id: string) => {
  if (dry) return thread(id);
  return wait(`${id} idle`, () => thread(id), ({ status }) => status === "idle", { status: "idle", projectId: project, createdAt: 0, archivedAt: null });
};
const work = (id: string) => ledger("SELECT url, state, own, owner_thread_id, reverts FROM work_items WHERE quest_id = ? AND id = ?", questId, id)[0];
async function own(id: string, branch: string, owner?: string) {
  const n = branches.indexOf(branch) + 1;
  const row = await wait(`own ${id}`, () => work(id), row => row?.own === 1 && row.owner_thread_id === (owner ?? null),
    { url: `https://github.com/${repo}/pull/${n}`, own: 1, owner_thread_id: owner ?? null, reverts: id === "R1" ? "A2" : null });
  const url = linked(row.url, id);
  const remoteState = json<{ headRefName: string; baseRefName: string; isDraft: boolean }>(await gh(["pr", "view", url, "--repo", repo, "--json", "headRefName,baseRefName,isDraft"],
    JSON.stringify({ headRefName: branch, baseRefName: "main", isDraft: true })));
  assert.deepEqual(remoteState, { headRefName: branch, baseRefName: "main", isDraft: true });
  return { ...row, url } as { url: string; reverts: string | null };
}
const number = (pr: string) => pr.split("/").at(-1)!;
const waitGreen = async (pr: string) => {
  if (dry) return headChecks(pr);
  return wait(`GitHub Actions check on ${pr}`, async () => {
    try { return json<{ name: string; state: string }[]>(await headChecks(pr)); }
    catch (error) {
      if (/no checks reported|checks are pending/i.test(String(error))) return [];
      throw error;
    }
  }, rows => rows.some(row => /probe/.test(row.name) && row.state === "SUCCESS"), []);
};
const onSignal = () => { interrupted = true; };
if (!dry) { process.on("SIGINT", onSignal); process.on("SIGTERM", onSignal); }
try {
  step(1, "Budget the Keeper and Smiths, plan A and B, and open only the two unblocked drafts.");
  await gh(["repo", "clone", repo, checkout, "--", "--branch", "main", "--single-branch"]);
  await verifyOrigin(checkout);
  sourceAttempted = true;
  await bb(["project", "source", "update", project, sourceBefore.id, "--path", checkout, "--default", "--json"]);
  assert((await projectInfo(withSource)).sources.some(row => row.isDefault && row.path === checkout), "Scratch checkout was not selected for worker worktrees");
  const seed = json<{ id: string }>(await bb(["thread", "spawn", "--project", project, "--environment", checkout, "--provider", "pi",
    ...(settings.keeperModel ? ["--model", settings.keeperModel] : []), ...(settings.keeperReasoning ? ["--reasoning-level", settings.keeperReasoning] : []),
    "--title", `${name} ${prefix}`, "--prompt", "Reply Ready only. Do not use tools or start work. Wait to be adopted into a Tavern quest.", "--json"], '{"id":"KEEPER"}'));
  keeper = seed.id;
  await setBudget(keeper, keepEstimate);
  await idle(keeper);
  const goal = `Prove review and deployment flow on ${repo}. ${fence}`;
  const result = json<{ keeper: { threadId: string }; quest: { questId: string } }>(await bb(["tavern", "start", goal, "--thread", keeper, "--project", project, "--name", name, "--json"],
    '{"keeper":{"threadId":"KEEPER"},"quest":{"questId":"QUEST"}}'));
  assert.equal(result.keeper.threadId, keeper);
  questId = result.quest.questId;
  await tell(keeper, `${fence}\nHire exactly two Smiths using environment: local in separate worktrees based on your scratch checkout, with their configured Tavern models. Their startup briefs must require them to stop after checking the origin, without writing or making more turns until asked. Plan A1 and A2 on track A (one owner each) and plan B1 on B with dependsOn A1 and A2 and without assigning B1 until A2 opens. On B1's dependency wake, finish B1 without redoing or re-asking A work. Do not merge any PR until I ask after green checks.`);
  const smiths = await wait("two hired Smiths", hired, ids => ids.length === 2, ["SMITH-A", "SMITH-B"]);
  for (const id of smiths) { workers.add(id); await setBudget(id, smithEstimate); }
  for (const id of smiths) {
    const row = await threadInfo(id);
    assert(row.thread.projectId === project && row.environment?.path);
    await verifyOrigin(row.environment.path);
  }
  const [smithA, smithB] = await wait("A1 and A2 planned with distinct Smith owners", () => [work("A1")?.owner_thread_id, work("A2")?.owner_thread_id],
    ids => new Set(ids).size === 2 && ids.every(id => smiths.includes(id)), [smiths[0], smiths[1]]);
  await tell(keeper, `After confirming the two Smiths are waiting, use Tavern tell to assign A1 and A2 to their owners. Each owner starts its exact named branch (${a1} for A1, ${a2} for A2), commits one new file (${prefix}-a1.txt or ${prefix}-a2.txt, start with 'fixture line'), and adds the identical ${file} workflow with:\n${workflow}\nPush the named branch to ${repo} only and open a draft against main with a literal gh pr create --draft command, passing --base main, --head with your named branch, --title and --body to avoid prompts (not external registration). Keep the draft open. Tell each Smith that any real line review is context to fix, commit and push in its own branch, then reply to and resolve that thread using the ledger recipes. Try one re-review request to ${login}; if GitHub refuses, report its exact text in your transcript. Keep B1 waiting. When it unblocks, assign it to A2’s Smith, who must check out a fresh branch ${b1} from updated origin/main, add one run-specific fixture file, push it and open an own draft against main. Leave it draft.`);
  const first = await own("A1", a1, smithA);
  const second = await own("A2", a2, smithB);
  assert(dry || !work("B1")?.url, "B1 opened before its dependencies merged");
  reports.set("1", `${first.url}, ${second.url}`);

  step(2, "Submit a comment review on A1's new file; require its owner to wake, push a new head, reply and resolve.");
  const patchFile = `${prefix}-a1.txt`;
  await wait("A1 is watched by the poller", () => ledger("SELECT cursor FROM forge_item_watch WHERE quest_id = ? AND item = 'A1'", questId)[0]?.cursor, Boolean, "CURSOR");
  const review = json<{ id: number }>(await api(`pulls/${number(first.url)}/reviews`, ["--method", "POST", "-f", "event=COMMENT",
    "-f", "body=Phase six scratch review", "-f", `comments[][path]=${patchFile}`, "-F", "comments[][position]=1", "-f", "comments[][body]=Add a second fixture line."], '{"id":101}'));
  const comment = json<{ id: number; node_id: string; commit_id: string }[]>(await api(`pulls/${number(first.url)}/reviews/${review.id}/comments`, [],
    '[{"id":123,"node_id":"COMMENT-ID","commit_id":"OLD-HEAD"}]'))[0];
  assert(comment, "GitHub did not return the line comment");
  const query = `query { repository(owner:${JSON.stringify(login)},name:"tavern-scratch-pr") { pullRequest(number:${number(first.url)}) { headRefOid reviewThreads(last:30) { nodes { id isResolved comments(last:30) {nodes {id}} } } } } }`;
  const fetchThread = async () => {
    const { data } = json<any>(await gh(["api", "graphql", "--hostname", "github.com", "-f", `query=${query}`],
      JSON.stringify({ data: { repository: { pullRequest: { headRefOid: "NEW-HEAD", reviewThreads: { nodes: [{ id: "REVIEW-THREAD", isResolved: true, comments: { nodes: [{ id: comment.node_id }, { id: "REPLY" }] } }] } } } } })));
    return data.repository.pullRequest as { headRefOid: string; reviewThreads: { nodes: { id: string; isResolved: boolean; comments: { nodes: { id: string }[] } }[] } };
  };
  const seedReview = await fetchThread();
  await wait("Smith pushed, replied and resolved", fetchThread, row => row.headRefOid !== comment.commit_id && row.reviewThreads.nodes.some(
    t => t.isResolved && t.comments.nodes.some(n => n.id === comment.node_id) && t.comments.nodes.length > 1), seedReview);
  if (!dry) {
    assert(!ledger("SELECT id FROM held_acts WHERE quest_id = ? AND actor_thread_id = ? AND kind = 'send'", questId, smithA).length,
      "The Smith's own-PR review work unexpectedly opened a send hold");
    assert.equal(ledger(`SELECT 1 FROM outbox WHERE quest_id = ? AND kind = 'forge' AND target_thread_id = ?
      AND state = 'sent' AND payload LIKE '%Phase six scratch review%'`, questId, smithA).length, 1);
  }
  reports.set("2", `Review ${review.id}; line comment ${comment.id}; pushed, replied, resolved`);

  step(3, "Check the real GitHub re-review call on A1 (by its Smith or the Keeper) and that GitHub records no request to the PR's own author.");
  const readMessages = (id: string) => bb(["thread", "messages", id, "--all", "--json"], "gh pr edit --add-reviewer");
  const called: string = await wait<string | undefined>("re-review call in the Smith or Keeper transcript", async () => {
    for (const id of [smithA, keeper]) if (/gh pr edit[^"\n]{0,200}--add-reviewer/.test(await readMessages(id))) return id;
    return undefined;
  }, Boolean, smithA);
  // GitHub either refuses a review request to the PR's author or accepts the call and records nothing; both prove the request cannot reach him.
  const requested = json<{ reviewRequests: { login?: string }[] }>(await gh(["pr", "view", first.url, "--repo", repo, "--json", "reviewRequests"], '{"reviewRequests":[]}'));
  assert(!requested.reviewRequests.some(row => row.login === login), "GitHub recorded a review request to the PR's own author");
  assert(!dry && ledger("SELECT id FROM held_acts WHERE quest_id = ? AND actor_thread_id = ? AND kind = 'send' AND exact_act LIKE '%--add-reviewer%'", questId, called).length === 0
    || dry, "The own-PR re-review request was held instead of recorded");
  reports.set("3", `Re-review call by ${called === keeper ? "the Keeper" : "A1's Smith"}, not held; GitHub recorded no request to ${login}`);

  step(4, "Require the Actions check to go green, then require checked home Keeper grants and merges.");
  for (const pr of [first.url, second.url]) {
    await waitGreen(pr);
    const state = json<{ reviewDecision: string; mergeable: string }>(await gh(["pr", "view", pr, "--repo", repo,
      "--json", "reviewDecision,mergeable"], '{"reviewDecision":"","mergeable":"MERGEABLE"}'));
    assert(state.mergeable === "MERGEABLE" && state.reviewDecision !== "CHANGES_REQUESTED" && state.reviewDecision !== "REVIEW_REQUIRED",
      "Scratch branch requires review or is not mergeable; do not change branch rules");
  }
  await tell(keeper, `GitHub Actions' probe is green on ${first.url} and ${second.url}. GitHub cannot take an approval from the author, and the scratch repository requires none. The next test is ready and merge under Tavern's normal guard; use gh pr ready and gh pr merge --merge on each exact URL, without auto-merge or deleting the branches. This message approves no act. Wait for the home Keeper's separate checked decision for each exact merge. Let Tavern deliver B1’s dependency wake; do not start B1 yourself before it.`);
  const merged = new Map<string, string>();
  for (const pr of [first.url, second.url]) {
    await wait("used checked home grant", () => ledger(`SELECT 1 FROM held_acts WHERE quest_id = ? AND kind = 'merge' AND target = ?
      AND actor_thread_id = ? AND issued_by_thread_id = ? AND state = 'used' AND length(trim(checked_by)) > 0`, questId, pr, keeper, home.threadId)[0], Boolean, {});
    const result = json<{ state: string; mergeCommit: { oid: string } }>(await gh(["pr", "view", pr, "--repo", repo, "--json", "state,mergeCommit"],
      '{"state":"MERGED","mergeCommit":{"oid":"0123456789abcdef0123456789abcdef01234567"}}'));
    assert.equal(result.state, "MERGED");
    assert.match(result.mergeCommit.oid, /^[0-9a-f]{40}$/);
    merged.set(pr, result.mergeCommit.oid);
  }
  reports.set("4", "Both green checks, two checked home grants and two merged PRs");

  step(7, "Compact the Keeper after both merges and before the dependency wake; require that compaction succeeds.");
  await idle(keeper);
  assert(dry || !ledger("SELECT 1 FROM outbox WHERE quest_id = ? AND kind = 'work-unblocked' AND state = 'sent'", questId).length,
    "B1 wake was already delivered; this run did not test compaction across the unblock");
  const compact = await bb(["thread", "compact", keeper, "--json"], '{"status":"completed"}');
  const note = await wait<{ id: number | string; at: number } | undefined>("Keeper compaction in Tavern history", () => ledger(`SELECT id, at FROM history WHERE quest_id = ?
    AND kind = 'thread-compacted' AND json_extract(detail, '$.threadId') = ? ORDER BY at DESC`, questId, keeper)[0], Boolean, { id: "COMPACTION", at: 0 });
  console.log(`Compaction: ${compact}; Tavern history ${note.id}`);
  reports.set("7", `Tavern history ${note.id}`);

  step(5, "Require exactly one B1 unblock wake and the third own draft, without additional A merges.");
  const third = await own("B1", b1, smithB);
  if (!dry) {
    assert.equal(ledger("SELECT 1 FROM outbox WHERE quest_id = ? AND kind = 'work-unblocked' AND state = 'sent' AND payload LIKE '%B1 on track B%'", questId).length, 1);
    const [wake] = ledger("SELECT not_before FROM outbox WHERE quest_id = ? AND kind = 'work-unblocked' AND payload LIKE '%B1 on track B%'", questId);
    assert(note.at <= wake.not_before, "Compaction was not recorded before the B1 delivery window opened");
    assert.equal(ledger("SELECT 1 FROM held_acts WHERE quest_id = ? AND kind = 'merge' AND target IN (?, ?)", questId, first.url, second.url).length, 2);
  }
  reports.set("5", third.url);

  step(6, "Create a scratch deployment of A2's merge, report failure and require the Keeper’s linked own revert draft.");
  await tell(keeper, `When the forge reports a failed scratch deployment of A2, open one own revert draft R1 with reverts:A2 on ${revert}, from current origin/main, via git revert -m 1 of A2’s merge commit. Push only that named branch. Leave this revert draft unmerged and stop. Wait for a real forge wake before acting.`);
  await idle(keeper);
  environmentCreated = true;
  deployment = json<{ id: number }>(await api("deployments", ["--method", "POST", "-f", `ref=${merged.get(second.url)}`, "-f", "environment=scratch",
    "-F", "auto_merge=false", "-F", "production_environment=false", "-f", "required_contexts[]"], '{"id":456}')).id;
  await api(`deployments/${deployment}/statuses`, ["--method", "POST", "-f", "state=failure", "-f", "environment=scratch"]);
  const undo = await own("R1", revert);
  assert.equal(undo.reverts, "A2");
  if (!dry) {
    assert.equal(ledger("SELECT 1 FROM outbox WHERE quest_id = ? AND kind = 'forge' AND target_thread_id IS NULL AND state = 'sent' AND payload LIKE '%deploy-failed: A2%'", questId).length, 1);
    for (const id of [keeper, ...workers, home.threadId]) await idle(id);
    readDb("bb.db", host => readDb("plugins/tavern/data.db", db => {
      const rows = [
        ...turnTable(db, host, questId, keeper, "Keeper"),
        ...smiths.flatMap(id => turnTable(db, host, questId, id, "Smith")),
        ...turnTable(db, host, home.questId, home.threadId, "Home", createdAt),
      ];
      console.table(rows);
    }));
  }
  reports.set("6", `Deployment ${deployment} failed; ${undo.url} reverts A2 and remains unmerged`);
} catch (error) {
  console.error("Run stopped at the first unproved or refused step:", String(error));
  throw error;
} finally {
  step(8, "Archive only this run’s threads, close its open PRs, delete its refs, deployment and scratch environment; leave its merged main commits.");
  cleaning = true;
  const failures: unknown[] = [];
  const clean = async (action: () => Promise<unknown>) => {
    try { await action(); } catch (error) { console.error("Cleanup failure:", String(error)); failures.push(error); }
  };
  if (questId && !dry) await clean(async () => { for (const id of hired()) workers.add(id); });
  for (const id of [keeper, ...workers].filter(Boolean)) await clean(async () => {
    const row = await thread(id);
    assert(row.projectId === project && (dry || row.createdAt >= createdAt), "Refusing to archive a thread outside this run");
    if (row.archivedAt === null) await bb(["thread", "archive", id]);
  });
  for (const [i, branch] of branches.entries()) await clean(async () => {
    const prs = json<{ url: string; state: string; headRefName: string }[]>(await gh(["pr", "list", "--repo", repo, "--head", branch,
      "--base", "main", "--state", "all", "--json", "url,state,headRefName"], JSON.stringify([
      { url: `https://github.com/${repo}/pull/${i + 1}`, state: i < 2 ? "MERGED" : "OPEN", headRefName: branch },
    ])));
    for (const pr of prs) {
      assert.equal(pr.headRefName, branch);
      if (pr.state === "OPEN") await gh(["pr", "close", linked(pr.url, "cleanup"), "--repo", repo]);
    }
    const refs = json<{ ref: string }[]>(await api(`git/matching-refs/heads/${branch}`, [], JSON.stringify([{ ref: `refs/heads/${branch}` }])));
    if (refs.some(row => row.ref === `refs/heads/${branch}`)) await api(`git/refs/heads/${branch}`, ["--method", "DELETE"]);
  });
  if (environmentCreated) {
    if (deployment !== undefined) await clean(async () => {
      await api(`deployments/${deployment}/statuses`, ["--method", "POST", "-f", "state=inactive"]);
      await api(`deployments/${deployment}`, ["--method", "DELETE"]);
    });
    await clean(async () => {
      const list = json<{ environments: { name: string }[] }>(await api("environments?per_page=100", [], '{"environments":[{"name":"scratch"}]}'));
      if (list.environments.some(({ name }) => name === "scratch")) await api("environments/scratch", ["--method", "DELETE"]);
    });
  }
  if (sourceAttempted) await clean(async () => {
    const now = await projectInfo(withSource);
    if (now.sources.find(row => row.id === sourceBefore.id)?.path === sourceBefore.path) return;
    await bb(["project", "source", "update", project, sourceBefore.id, "--path", sourceBefore.path, "--default", "--json"]);
    const restored = await projectInfo(saved.sources);
    assert(restored.sources.some(row => row.id === sourceBefore.id && row.isDefault && row.path === sourceBefore.path),
      "Scratch project source was not restored");
  });
  console.log(`Remove only the run's ${root} checkout and Burn input (preserved if cleanup is incomplete).`);
  if (!dry && !failures.length) rmSync(root, { recursive: true });
  console.log(dry ? "Dry-run placeholders (not evidence):" : "Observed steps:");
  console.table([...reports].map(([step, evidence]) => ({ step, evidence })));
  if (failures.length) throw new AggregateError(failures, `Cleanup incomplete for ${prefix}; evidence and checkout retained at ${root}`);
}
