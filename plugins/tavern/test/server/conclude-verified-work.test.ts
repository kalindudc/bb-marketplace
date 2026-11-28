// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { registerJournal } from "../../src/server/journal";
import { registerTools } from "../../src/server/tools";
import { requireUserAct } from "../../src/server/authority";
import { KEEPER_SUBJECT_OWNER } from "../../src/shared/waypoint";
import { setup } from "./runtime-fixture";
import { planInput, seedQuest, waypointEntry } from "./support";

const fixtures: (() => void)[] = [];
afterEach(() => { for (const cleanup of fixtures.splice(0).reverse()) cleanup(); });

function repositoryFixture({ base = "main", registeredBase = base as string | null, remote = false, sourceHost = "host" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "tavern-conclude-"));
  fixtures.push(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", base);
  git("commit", "--allow-empty", "--no-gpg-sign", "-m", "Seed");
  git("switch", "-c", "draft-work");
  git("commit", "--allow-empty", "--no-gpg-sign", "-m", "Previous submission");
  const old = git("rev-parse", "HEAD");
  git("commit", "--amend", "--allow-empty", "--no-gpg-sign", "-m", "Verified subject");
  const commit = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "--no-gpg-sign", "-m", "Checker snapshot");
  const snapshot = git("rev-parse", "HEAD");
  git("reset", "--hard", commit);
  const f = setup({ projects: { get: async () => ({ id: "project", gitRemoteUrl: remote ? "https://example.invalid/repos/project.git" : null,
    sources: [{ projectId: "project", hostId: sourceHost, path: root, isDefault: true }] }) },
    environments: { list: async () => [{ projectId: "project", hostId: sourceHost, path: root, isGitRepo: true, isWorktree: false, defaultBranch: registeredBase }] } });
  fixtures.push(() => f.k.store.db.close());
  return { ...f, git, root, commit, old, snapshot };
}

async function fixture({ noCommit = false, verdicted = false, base = "main", registeredBase = base as string | null,
  remote = false, sourceHost = "host", evidence = "full", keeperChecked = false } = {}) {
  const f = repositoryFixture({ base, registeredBase, remote, sourceHost });
  const { git, commit, old, snapshot } = f;
  const q = await seedQuest(f.k, "lead", "Finish the work", "Work");
  const plan = planInput(q.id);
  f.k.plan("lead", keeperChecked ? { ...plan, waypoints: [{ ...plan.waypoints[0]!, check: "keeper" }] } : plan);
  f.k.answerAsk(f.k.store.openAsks("lead", q.id)[0]!.id, "approve", null, "page", "user");
  const entry = waypointEntry("maker", q.id);
  const note = (ref: string, detail = "") => ({ kind: "note" as const, ref, detail, exitCode: null });
  f.port.linkedEntries = id => id !== q.id ? [] : [{ ...entry, status: keeperChecked ? "done" : "verified",
    ...(evidence === "stored" ? { submissionSubject: commit } : {}),
    evidence: noCommit || evidence === "stored" ? entry.evidence : evidence === "short" ? [note(`commit ${commit.slice(0, 7)}`)] :
      evidence === "unknown" ? [note("commit deadbee")] : [note(`commit ${old}`), note(`commit ${verdicted ? old : commit}`)],
    review: { actor: { kind: "agent", threadId: keeperChecked ? "lead" : "warden" }, at: f.time(), reason: null, previousNote: null, memberEvidenceAt: null,
      ...(keeperChecked ? { kind: "keeper" as const } : {}),
      evidence: noCommit ? [note("Research checked")] : [...(verdicted ? [note(commit)] : [note("Tests checked")]), note(snapshot, "Tavern checker snapshot commit")] },
  }];
  expect(f.k.summary(q.id).waypoints[0]?.state).toBe(keeperChecked ? "accepted" : "verified");
  registerTools(f.bb, f.runtime);
  const wrap = (reason?: string) => f.harness.behavior.invokeAgentTool("tavern_wrap", { boardQuestId: q.id, outcome: "Checked", left: "", next: [],
    ...(reason === undefined ? {} : { unmerged: { reason } }) }, { threadId: "lead" });
  const card = () => f.k.store.openAsks("lead", q.id).find(ask => ask.kind === "conclude");
  const pullRequest = (state: "draft" | "merged", overrides: { boardQuestId?: string; pushedHead?: string; owner?: string } = {}) =>
    f.k.store.recordPullRequest({ projectId: "project", boardQuestId: q.id, keeperThreadId: "lead", memberThreadId: "maker", owner: "maker",
      url: "https://example.invalid/example/repo/pull/12", forge: null, head: "draft-work", base, memberHead: commit, pushedHead: null, verifiedCommit: null,
      state, ...overrides }, f.time());
  return { ...f, q, git, commit, old, wrap, card, pullRequest };
}

it("refuses a branch-only verified commit, then allows the same commit once it reaches the base", async () => {
  const f = await fixture();
  await expect(f.wrap()).rejects.toThrow(new RegExp(`merge ask.*${f.commit}.*unmerged`, "i"));
  expect(f.card()).toBeUndefined();
  expect(f.k.quest(f.q.id).phase).toBe("build");
  f.git("switch", "main");
  f.git("merge", "--ff-only", "draft-work");
  await f.wrap();
  expect(f.card()?.effect).toMatchObject({ type: "conclude", draft: { verifiedWork: [{ commit: f.commit, location: "On main" }] } });
});

function registerKeeperJournal(f: ReturnType<typeof repositoryFixture>) {
  const { k } = f;
  f.bb.sdk.threads.getPluginMetadata = async () => ({});
  const journal = registerJournal(f.bb, k.store.db, {
    roleOf: id => f.runtime.journalRole(id), invalidate: () => {},
    keeperWaypointCall: (id, input) => k.journalWaypointCall(id, input),
  });
  Object.assign(f.port, journal);
  registerTools(f.bb, f.runtime);
  const run = (name: string, input: unknown) => f.harness.behavior.invokeAgentTool(name, input, { threadId: "lead" });
  return { journal, run };
}

it.each<{ owner: string | null; legacy?: boolean }>([
  { owner: "keeper" }, { owner: KEEPER_SUBJECT_OWNER }, { owner: "lead" }, { owner: null }, { owner: "keeper", legacy: true },
])("concludes after an approved fast-forward (owner: $owner, legacy: $legacy)", async ({ owner, legacy }) => {
  const f = repositoryFixture();
  const { k, git, root, commit } = f;
  const { journal, run } = registerKeeperJournal(f);
  const q = await seedQuest(k, "lead", "Check and land the change", "Land");
  const plan = planInput(q.id);
  const work = plan.waypoints[0]!;
  const waypoints = [
    { ...work, owner: "smith", check: "warden" as const },
    { ...work, id: "w2", title: "Fast-forward main to the checked commit", owner, check: "keeper" as const, dependsOn: ["w1"] },
  ];
  const party = [
    { classId: "smith", characterId: null, model: null, purpose: "Build on the branch", waypointIds: ["w1"] },
    { classId: "warden", characterId: null, model: null, purpose: "Check the exact commit", waypointIds: ["w1"] },
  ];
  const version = legacy ? k.plan("lead", { ...plan, waypoints, party })
    : await f.runtime.plan("lead", { ...plan, waypoints, party });
  const storedOwner = legacy ? "keeper" : owner === null ? null : KEEPER_SUBJECT_OWNER;
  const stored = () => k.store.get("plans", `${q.id}:${version.version}`)!.waypoints[1]?.owner;
  if (legacy) expect(stored()).toBe(storedOwner);
  await f.runtime.answerAsk(k.store.openAsks("lead", q.id).find(a => a.kind === "greenlight")!.id, "approve", null, "page", true);

  const brief = { outcome: "Build the change", mode: "make-it-work" as const, outOfScope: "Merging", doneWhen: "Checks pass", context: [], questions: [], timeboxMinutes: null };
  const smith = await f.runtime.hire("lead", "project", { classId: "smith", boardQuestId: q.id, waypointId: "w1", title: "Build", brief });
  const entry = journal.linkedEntries(q.id).find(e => e.link?.waypointId === "w1" && e.threadId === smith.threadId)!;
  const proof = [{ kind: "note", ref: `commit ${commit}`, detail: "", exitCode: null }];
  const tool = (threadId: string, input: unknown) => f.harness.behavior.invokeAgentTool("journal", input, { threadId });
  await expect(tool(smith.threadId, { action: "done", id: entry.id, evidence: proof })).resolves.toContain("done");
  await expect(run("journal", { action: "verify", threadId: smith.threadId, id: entry.id, reason: "Not a Keeper check" })).resolves.toMatchObject({ isError: true });
  const warden = await f.runtime.hire("lead", "project", { classId: "warden", boardQuestId: q.id, waypointId: "w1", title: "Check",
    brief: { ...brief, outcome: "Check the exact commit" } });
  await expect(tool(warden.threadId, {
    action: "verify", threadId: smith.threadId, id: entry.id,
    evidence: [{ kind: "command", ref: "npm test", detail: "Checks pass", exitCode: 0 }],
  })).resolves.toContain("verified");
  expect(k.summary(q.id).waypoints[0]?.state).toBe("verified");

  git("switch", "main");
  const command = `git merge --ff-only ${commit}`;
  await run("tavern_ask", {
    boardQuestId: q.id, kind: "merge", question: "Fast-forward main to the checked commit?", why: "The Warden verified it",
    target: { commit, command, merge: { repository: root, sourceBranch: "draft-work", targetBranch: "main" } },
    meanwhile: "Wait for approval", holds: ["w2"],
    options: [{ id: "approve", label: "Approve", detail: "Allow this fast-forward", recommended: false }],
  });
  const ask = k.store.openAsks("lead", q.id).find(a => a.kind === "merge")!;
  await f.runtime.answerAsk(ask.id, "approve", null, "page", true);
  expect(k.store.get("asks", ask.id)).toMatchObject({ state: "answered", answer: { by: "user", optionId: "approve" } });
  git("merge", "--ff-only", commit);
  expect(git("rev-parse", "main")).toBe(commit);

  const evidence = [{ kind: "command", ref: command, detail: `main now points to ${commit}`, exitCode: 0 }];
  await run("journal", { action: "add", description: "Fast-forwarded main" });
  const id = journal.get("lead").entries.at(-1)!.id;
  await run("journal", { action: "done", id, evidence });
  await expect(run("journal", { action: "link", id, link: { boardQuestId: q.id, waypointId: "w2" } })).resolves.toContain("linked");
  await run("journal", { action: "reopen", id, reason: "Resubmit under the waypoint link" });
  await expect(run("journal", { action: "done", id, evidence })).resolves.toContain("done");
  await expect(run("journal", { action: "verify", id, reason: "The approved fast-forward put the checked commit on main." })).resolves.toContain("Accepted w2");
  expect(k.summary(q.id).waypoints).toMatchObject([{ state: "verified" }, { state: "accepted", owner: KEEPER_SUBJECT_OWNER, checkedBy: [] }]);
  expect(stored()).toBe(storedOwner);

  await run("tavern_wrap", { boardQuestId: q.id, outcome: "Checked and landed", left: "", next: [] });
  const closing = k.store.openAsks("lead", q.id).find(a => a.kind === "conclude");
  expect(closing?.effect).toMatchObject({ type: "conclude", draft: { verifiedWork: [{ commit, location: "On main" }] } });
  expect(closing?.options.map(option => option.id)).toEqual(["conclude", "hold"]);
  await f.runtime.answerAsk(closing!.id, "conclude", null, "page", true);
  expect(k.quest(q.id).phase).toBe("done");
});

it("PE: a user-approved acceptance of the Keeper's own entry still requires the commit to land", async () => {
  const f = repositoryFixture();
  const { k, commit } = f;
  const { journal, run } = registerKeeperJournal(f);
  const q = await seedQuest(k, "lead", "Check a branch", "Check");
  const plan = planInput(q.id);
  await f.runtime.plan("lead", { ...plan, waypoints: [{ ...plan.waypoints[0]!, owner: null, check: "keeper" }] });
  await f.runtime.answerAsk(k.store.openAsks("lead", q.id)[0]!.id, "approve", null, "page", true);
  await run("journal", { action: "add", description: "Checked the branch" });
  const id = journal.get("lead").entries.at(-1)!.id;
  await run("journal", { action: "link", id, link: { boardQuestId: q.id, waypointId: "w1" } });
  await run("journal", { action: "done", id, evidence: [{ kind: "note", ref: `commit ${commit}` }] });
  await run("tavern_ask", { boardQuestId: q.id, kind: "decision", question: "Check this branch?", why: "Check without merging",
    meanwhile: "Await the answer", holds: ["w1"], options: [{ id: "approve", label: "Approve", detail: "Check the branch", recommended: true }] });
  await f.runtime.answerAsk(k.store.openAsks("lead", q.id)[0]!.id, "approve", null, "page", true);
  await expect(run("journal", { action: "verify", id, reason: "Checked the approved branch" })).resolves.toContain("Accepted w1");
  await expect(run("tavern_wrap", { boardQuestId: q.id, outcome: "Checked", left: "", next: [] }))
    .rejects.toThrow(new RegExp(`merge ask.*${commit}.*unmerged`, "i"));
  expect(k.store.openAsks("lead", q.id)).toEqual([]);
});

it("requires the user to conclude a pre-approved root quest if checked work is unmerged", async () => {
  const f = await fixture();
  f.k.authority.preapprove(f.q.id, { greenlight: null, placement: false, conclude: true, endsAt: null },
    requireUserAct({ experimental_caller: { kind: "client" } } as never, "preapproveQuest"));
  await f.wrap("Local experiment only.");
  await f.runtime.applyStandingAnswers(f.q.id);
  const ask = f.card();
  expect(ask?.effect).toMatchObject({ type: "conclude", draft: { requiresExplicit: true,
    verifiedWork: [{ commit: f.commit, location: "On branch draft-work, not merged: Local experiment only." }] } });
  expect(f.k.quest(f.q.id).phase).toBe("closing");
  await f.runtime.answerAsk(ask!.id, "conclude", null, "page", true);
  expect(f.k.store.get("asks", ask!.id)?.answer?.by).toBe("user");
  expect(f.k.quest(f.q.id).phase).toBe("done");
});

it("uses the verdict's exact subject and the project's configured base", async () => {
  const f = await fixture({ verdicted: true, base: "trunk" });
  f.git("branch", "-f", "trunk", f.commit);
  await f.wrap();
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: "On trunk" }] } });
});

it.each(["short", "stored"])("gates the exact commit when journal evidence is %s", async evidence => {
  const f = await fixture({ evidence });
  await expect(f.wrap()).rejects.toThrow(new RegExp(`merge ask.*${f.commit}`, "i"));
  f.git("branch", "-f", "main", f.commit);
  await f.wrap();
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: "On main" }] } });
  await f.runtime.answerAsk(f.card()!.id, "conclude", null, "page", true);
  expect(f.k.quest(f.q.id).phase).toBe("done");
});

it.each([false, true])("requires a reason when a named short commit cannot be resolved (matching branch name: %s)", async matchingBranch => {
  const f = await fixture({ evidence: "unknown" });
  if (matchingBranch) f.git("branch", "deadbee", "main");
  await expect(f.wrap()).rejects.toThrow(/merge ask.*deadbee/i);
  await f.wrap("Checkout no longer has the work.");
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: "deadbee", location: "Merge not confirmed: Checkout no longer has the work." }] } });
});

it("checks accepted work the Keeper reviewed", async () => {
  const f = await fixture({ keeperChecked: true, evidence: "stored" });
  await expect(f.wrap()).rejects.toThrow(/merge ask/i);
  f.git("branch", "-f", "main", f.commit);
  await f.wrap();
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: "On main" }] } });
});

it("cannot confirm landing for a remote repo with no registered base", async () => {
  const f = await fixture({ registeredBase: null, remote: true });
  f.git("branch", "-f", "main", f.commit);
  await expect(f.wrap()).rejects.toThrow(/merge ask/i);
  await f.wrap("Keep this draft.");
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: expect.stringContaining("merge not confirmed: Keep this draft.") }] } });
});

it("checks ancestry from the registered base even in a detached checkout", async () => {
  const f = await fixture();
  f.git("branch", "-f", "main", f.commit);
  f.git("switch", "--detach", f.old);
  await f.wrap();
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: "On main" }] } });
});

it("counts work on the origin-tracking base without a fetch or a local merge", async () => {
  const f = await fixture({ remote: true });
  const before = f.git("rev-parse", "main");
  f.git("remote", "add", "origin", "https://example.invalid/repos/project.git");
  f.git("update-ref", "refs/remotes/origin/main", f.commit);
  await f.wrap();
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: "On main" }] } });
  expect(f.git("rev-parse", "main")).toBe(before);
});

it("cannot confirm landing without a server checkout unless an exact owned PR merged", async () => {
  const f = await fixture({ sourceHost: "different-host" });
  await expect(f.wrap()).rejects.toThrow(/merge ask/i);
  await f.wrap("Keep this draft.");
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: "Merge not confirmed: Keep this draft." }] } });
  f.pullRequest("merged");
  await f.wrap();
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: "In PR #12, merged" }] } });
});

it("accepts an exact owned PR after the existing forge refresh confirms it merged", async () => {
  const f = await fixture();
  f.pullRequest("draft");
  vi.spyOn(f.runtime.placements().forge, "inspect").mockResolvedValue({ state: "merged", headCommit: f.commit });
  await f.wrap();
  expect(f.card()?.effect).toMatchObject({ type: "conclude", draft: { verifiedWork: [{ commit: f.commit, location: "In PR #12, merged" }] } });
});

it("only accepts an open PR with a nonblank reason and shows both on the card", async () => {
  const f = await fixture();
  f.pullRequest("draft");
  await expect(f.wrap()).rejects.toThrow(/merge ask/i);
  await expect(f.wrap("   ")).rejects.toThrow();
  expect(f.card()).toBeUndefined();
  await f.wrap("The user asked for a PR only.");
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: "In PR #12, open: The user asked for a PR only." }] } });
});

it.each([{ boardQuestId: "another-quest" }, { owner: "user" }, { pushedHead: "a".repeat(40) }])("does not count a merged PR without this quest's exact commit: %j", async overrides => {
  const f = await fixture();
  f.pullRequest("merged", overrides);
  await expect(f.wrap()).rejects.toThrow(/merge ask/i);
});

it("does not credit a later push to the branch of an already merged PR", async () => {
  const f = await fixture();
  f.pullRequest("merged", { pushedHead: f.old });
  f.pullRequest("draft", { pushedHead: f.commit });
  await expect(f.wrap()).rejects.toThrow(/merge ask/i);
});

it("does not accept an old Conclude card that does not name the verified work", async () => {
  const f = await fixture();
  const ask = f.k.ask("lead", { boardQuestId: f.q.id, kind: "conclude", effect: { type: "conclude", draft: { outcome: "Checked", left: "" } },
    question: "Conclude?", why: "Checked", options: [{ id: "conclude", label: "Conclude", detail: "Record the result", recommended: true }],
    holds: [], meanwhile: "Wait for the answer" });
  await expect(f.runtime.answerAsk(ask.id, "conclude", null, "page", true)).rejects.toThrow(/verified commits/i);
  expect(f.k.quest(f.q.id).phase).not.toBe("done");
  expect(f.k.store.get("asks", ask.id)?.state).toBe("withdrawn");
});

it("discloses why branch-only work stays unmerged", async () => {
  const f = await fixture();
  await f.wrap("Local experiment only.");
  expect(f.card()?.effect).toMatchObject({ draft: { verifiedWork: [{ commit: f.commit, location: "On branch draft-work, not merged: Local experiment only." }] } });
});

it("leaves a verified research waypoint with no commit unaffected without reading Git", async () => {
  const f = await fixture({ noCommit: true });
  const project = vi.spyOn(f.bb.sdk.projects, "get");
  await f.wrap();
  expect(f.card()?.effect).toMatchObject({ type: "conclude", draft: { outcome: "Checked" } });
  expect(project).not.toHaveBeenCalled();
});
