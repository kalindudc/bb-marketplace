// @vitest-environment node
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as gitRunner from "../../src/host/git";
import { createJournalStore } from "../../src/server/journal/store";
import { evidenceCommit } from "../../src/server/journal/submission-commit";
import { KEEPER_SUBJECT_OWNER } from "../../src/shared/waypoint";
import { evaluate } from "../../src/scope/engine";
import { scopeForClass } from "../../src/scope/presets";
import { sandboxCommand } from "../../src/scope/sandbox";
import { linkedWorktree } from "../scope/git-fixture";
import { setup } from "./runtime-fixture";
import { putMemberFixture } from "./member-fixture";
import type { Evidence } from "../../src/shared/schema";
import { makeThreadResponse } from "./host";
import { planInput, seedQuest } from "./support";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const command = "node --test --test-reporter=tap check.cjs";

function fixture(kind: "primary" | "linked" | "not-git" = "primary", hostId = "host", withJournal = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tavern-checker-snapshot-")));
  roots.push(root);
  const { main, worktree, git } = linkedWorktree(root);
  const source = kind === "linked" ? worktree : kind === "primary" ? main : join(root, "ordinary-folder");
  if (kind === "not-git") mkdirSync(source);
  const f = setup({ environments: { get: async () => ({ id: "env", hostId, path: source, isGitRepo: kind !== "not-git", isWorktree: kind === "linked" }) } });
  f.bb.sdk.threads.get = async ({ threadId }) => makeThreadResponse({ id: threadId, environmentId: "env", providerId: "pi", status: "idle" });
  f.bb.sdk.threads.getPluginMetadata = async () => ({});
  f.bb.sdk.threads.storageLocation = async () => ({ hostId, storageRootPath: root });
  f.bb.sdk.threads.stop = async () => ({ ok: true });
  const journal = withJournal ? createJournalStore(f.bb, f.k.store.db, {
    roleOf: threadId => f.runtime.journalRole(threadId), invalidate: () => {},
    captureSubmissionSubject: (threadId, links, commit) => f.runtime.captureCheckerSubmissionSubject(threadId, links, commit),
    beforeVerdict: (caller, maker, entries) => f.runtime.beforeLinkedCheckerVerdict(caller, maker, entries),
  }) : undefined;
  if (journal) Object.assign(f.k, { journal });
  f.runtime.enableScopes({ dataDir: root, installGuard: false, policyOptions: { home: root } });
  const scopes = f.runtime.scopes!;
  const bind = (token = randomUUID()) => scopes.checkerChecks("maker-env", [command], token);
  return { ...f, scopes, root, main, worktree, source, git, bind, journal };
}

function dirty({ main, git }: ReturnType<typeof fixture>) {
  for (const [path, text] of Object.entries({ tracked: "base\n", removed: "base\n", ".gitignore": "ignored\n" })) writeFileSync(join(main, path), text);
  git(main, "add", "-A"); git(main, "commit", "-qm", "base files");
  writeFileSync(join(main, "tracked"), "stashed\n"); git(main, "stash", "push", "-qm", "keep me");
  writeFileSync(join(main, "tracked"), "staged\n"); git(main, "add", "tracked");
  writeFileSync(join(main, "tracked"), "working tree\n");
  writeFileSync(join(main, "new"), "not yet tracked\n");
  writeFileSync(join(main, "ignored"), "leave this here\n");
  writeFileSync(join(main, "check.cjs"), "require('node:assert/strict').equal(require('node:fs').readFileSync('tracked', 'utf8'), 'working tree\\n');\n");
  git(main, "add", "new", "check.cjs");
  rmSync(join(main, "removed"));
}

function identity({ main, git }: ReturnType<typeof fixture>) {
  const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
  const files = (dir: string): unknown[] => readdirSync(dir).sort().filter(name => name !== ".git").map(name => {
    const path = join(dir, name), stat = lstatSync(path);
    return [name, stat.mode, stat.isDirectory() ? files(path) : stat.isSymbolicLink() ? readlinkSync(path) : hash(readFileSync(path))];
  });
  return {
    head: git(main, "rev-parse", "HEAD").trim(),
    symbolicHead: hash(readFileSync(join(main, ".git", "HEAD"))),
    index: hash(readFileSync(join(main, ".git", "index"))),
    branches: hash(git(main, "for-each-ref", "refs/heads")),
    stash: hash(git(main, "stash", "list", "--format=%H %gs")),
    workingTree: hash(JSON.stringify(files(main))),
  };
}

it("runs a check in a detached snapshot without changing a dirty primary checkout", async () => {
  const f = fixture(); dirty(f);
  mkdirSync(join(f.main, ".bb", "press"), { recursive: true });
  writeFileSync(join(f.main, ".bb", "press", "composer.json"), "{}\n");
  const before = identity(f), token = randomUUID(), worktrees = f.git(f.main, "worktree", "list", "--porcelain");
  const { checks, problems, snapshot } = await f.bind(token);
  expect(problems).toEqual([]);
  const root = checks.worktree!;
  expect(root.startsWith(f.root + "/checker-snapshots/")).toBe(true);
  expect(checks.sourceWorktree).toBe(f.main);
  expect(f.git(root, "rev-parse", "HEAD").trim()).toBe(snapshot!.commit);
  expect(f.git(root, "rev-parse", "HEAD^").trim()).toBe(before.head);
  expect(f.git(root, "branch", "--show-current")).toBe("");
  expect(readFileSync(join(root, "tracked"), "utf8")).toBe("working tree\n");
  expect(readFileSync(join(root, "new"), "utf8")).toBe("not yet tracked\n");
  expect(existsSync(join(root, "ignored"))).toBe(false);
  expect(existsSync(join(root, ".bb", "press", "composer.json"))).toBe(false);
  expect(existsSync(join(root, "removed"))).toBe(false);
  const scope = { ...scopeForClass("warden"), checks };
  expect(evaluate(scope, { kind: "bash", toolName: "bash", input: { command }, cwd: root })).toMatchObject({ allow: true, check: true });
  expect(evaluate(scope, { kind: "bash", toolName: "bash", input: { command }, cwd: f.main })).toMatchObject({ allow: false });
  expect(evaluate(scope, { kind: "write", toolName: "write", input: { path: join(f.main, "tracked") }, cwd: root })).toMatchObject({ allow: false, ruleId: "checker-write" });
  expect(execFileSync("/bin/bash", ["-c", sandboxCommand(scope, command, true)], { cwd: root, encoding: "utf8" })).toContain("# fail 0");
  if (process.platform === "darwin") {
    const write = `printf overwrite > '${join(f.main, "tracked")}'`;
    for (const checking of [false, true]) expect(() => execFileSync("/bin/bash", ["-c", sandboxCommand(scope, write, checking)], { cwd: root, stdio: "pipe" })).toThrow();
  }
  expect(identity(f)).toEqual(before);
  await f.scopes.checkerSnapshots.remove(token);
  expect(existsSync(root)).toBe(false);
  expect(f.git(f.main, "worktree", "list", "--porcelain")).toBe(worktrees);
  const after = identity(f);
  expect(after).toEqual(before);
  if (process.env.TAVERN_MEASURE_CHECKER_IDENTITY === "1")
    process.stdout.write(`FIXTURE_BEFORE=${JSON.stringify(before)}\nFIXTURE_AFTER=${JSON.stringify(after)}\n`);
});

it("pins a fresh tree after edits without changing the earlier snapshot and sweeps orphaned worktrees", async () => {
  const f = fixture(); dirty(f);
  const first = await f.bind();
  writeFileSync(join(f.main, "tracked"), "next submission\n");
  const second = await f.bind();
  expect(first.snapshot!.commit).not.toBe(second.snapshot!.commit);
  expect(readFileSync(join(first.checks.worktree!, "tracked"), "utf8")).toBe("working tree\n");
  expect(readFileSync(join(second.checks.worktree!, "tracked"), "utf8")).toBe("next submission\n");
  await f.runtime.reconcile();
  expect(existsSync(first.checks.worktree!)).toBe(false);
  expect(existsSync(second.checks.worktree!)).toBe(false);
});

it("protects snapshots from Keeper writes and only lets the owning checker shell write ignored outputs", async () => {
  const f = fixture(); dirty(f);
  const { snapshot, checks } = await f.bind();
  const other = await f.bind();
  const worktree = checks.worktree!, target = join(worktree, "tracked"), ignored = join(worktree, "ignored");
  const keeper = await f.scopes.api.writeScope("lead", scopeForClass("keeper"));
  const warden = await f.scopes.api.writeScope("warden", { ...scopeForClass("warden"), checks });
  const write = `printf tampered > '${target}'`;
  expect.soft(evaluate(keeper, { kind: "write", toolName: "write", input: { path: target }, cwd: f.main }))
    .toMatchObject({ allow: false, ruleId: "tavern-control-files" });
  expect.soft(evaluate(keeper, { kind: "bash", toolName: "bash", input: { command: write }, cwd: f.main }))
    .toMatchObject({ allow: false, ruleId: "tavern-control-files" });
  if (process.platform === "darwin") {
    const shell = (scope: typeof keeper, command: string, checking = false) => execFileSync("/bin/bash", ["-c", sandboxCommand(scope, command, checking)], { cwd: worktree, stdio: "pipe" });
    expect.soft(() => shell(keeper, write)).toThrow();
    expect.soft(() => shell(warden, `printf output > '${ignored}'`)).toThrow();
    expect.soft(() => shell(warden, write, true)).toThrow();
    expect.soft(() => shell(warden, `printf output > '${join(other.checks.worktree!, "ignored")}'`, true)).toThrow();
    shell(warden, `printf output > '${ignored}'`, true);
    expect(readFileSync(ignored, "utf8")).toBe("output");
    expect(readFileSync(target, "utf8")).toBe("working tree\n");
  }
  await f.scopes.checkerSnapshots.remove(snapshot!.id);
  await f.scopes.checkerSnapshots.remove(other.snapshot!.id);
});

it("closes checks if the checkout changes after Git writes the snapshot tree", async () => {
  const f = fixture(); dirty(f);
  const git = gitRunner.git;
  const spy = vi.spyOn(gitRunner, "git").mockImplementation(async (root, args, options) => {
    const value = await git(root, args, options);
    if (root === f.main && args.at(-1) === "write-tree") writeFileSync(join(f.main, "tracked"), "changed during capture\n");
    return value;
  });
  try {
    const result = await f.bind();
    expect(result.checks.worktree).toBeUndefined();
    expect(result.problems.join("\n")).toContain("checkout changed during the snapshot");
    expect(readdirSync(join(f.root, "checker-snapshots"))).toEqual([]);
  } finally { spy.mockRestore(); }
});

it("keeps a committed linked worktree live without a snapshot sandbox", async () => {
  const f = fixture("linked");
  const commit = f.git(f.worktree, "rev-parse", "HEAD").trim();
  const result = await f.scopes.checkerChecks("maker-env", [command], randomUUID(), "Snapshot sandbox unavailable", commit);
  expect(result).toEqual({ checks: { worktree: f.source, commands: [command] }, problems: [] });
});

it.each([["not-git", "host"], ["primary", "other-host"]] as const)("closes checks for %s on %s", async (kind, host) => {
  const f = fixture(kind, host);
  expect(await f.bind()).toMatchObject({ checks: { commands: [command] }, problems: [expect.stringContaining("checks are closed, ordinary reads remain available")] });
  expect(existsSync(join(f.root, "checker-snapshots"))).toBe(false);
});

async function checkerQuest(waypointIds = ["w1"], options: {
  owner?: string | null;
  check?: "keeper" | "warden";
  secondMaker?: boolean;
  wardenProvider?: string;
  prepare?: (f: ReturnType<typeof fixture>) => Evidence[] | undefined;
} = {}) {
  const f = fixture("primary", "host", true); dirty(f);
  const journal = f.journal!, q = await seedQuest(f.k, "lead", "Check the proposed change", "CHK");
  const plan = planInput(q.id);
  if (options.secondMaker) {
    writeFileSync(join(f.worktree, "tracked"), "Smith base\n");
    f.git(f.worktree, "add", "tracked"); f.git(f.worktree, "commit", "-qm", "Smith base");
    writeFileSync(join(f.worktree, "tracked"), "Smith's uncommitted work\n");
    putMemberFixture(f.k.store, "maker", { ...f.k.member("lead")!, threadId: "maker", classId: "smith", role: "member",
      keeperThreadId: "lead", boardQuestId: q.id, waypointId: "w2", repo: "project" });
    f.bb.sdk.threads.get = async ({ threadId }) => makeThreadResponse({ id: threadId, environmentId: threadId === "maker" ? "linked" : "env",
      providerId: threadId === "maker" || threadId === "lead" ? "pi" : options.wardenProvider ?? "pi", status: "idle" });
    const primary = f.bb.sdk.environments.get;
    f.bb.sdk.environments.get = async input => input.environmentId === "linked"
      ? { ...await primary(input), path: f.worktree, isWorktree: true } : primary(input);
  }
  const owner = options.owner === undefined ? KEEPER_SUBJECT_OWNER : options.owner;
  await f.runtime.plan("lead", { ...plan, waypoints: waypointIds.map(id => ({ ...plan.waypoints[0]!, id, title: `Check ${id}`, owner: options.secondMaker && id === "w2" ? "maker" : owner, check: options.check ?? "warden", doneWhen: "Run `" + command + "`" })), party: [
    { classId: "warden", characterId: null, model: null, purpose: "Check the work", waypointIds },
  ] });
  f.k.answerAsk(f.k.asks("lead").find(ask => ask.kind === "greenlight" && ask.state === "open")!.id, "approve", null, "page", "user");
  await journal.prepare("lead");
  const makerOf = (waypointId: string) => options.secondMaker && waypointId === "w2" ? "maker" : "lead";
  const entries = new Map<string, string>();
  const link = (waypointId: string) => {
    const maker = makerOf(waypointId);
    const id = journal.linkWaypoint(maker, { boardQuestId: q.id, waypointId }, `Check ${waypointId}`, maker, { kind: "tavern" });
    entries.set(waypointId, id);
    return id;
  };
  const proof = options.prepare?.(f);
  const submit = (detail: string, waypointId = "w1", evidence: Evidence[] = proof ?? [{ kind: "file", ref: "tracked", detail, exitCode: null }]) => journal.runTool(makerOf(waypointId), { action: "done", id: entries.get(waypointId) ?? link(waypointId), evidence });
  const hire = (waypointId = "w1") => f.runtime.hire("lead", "project", { classId: "warden", boardQuestId: q.id, waypointId, title: "Check", brief: {
    outcome: "Check the proposed change", mode: "make-it-work", outOfScope: "Editing the original", doneWhen: "Checks pass", context: [], questions: [], timeboxMinutes: null,
  } });
  const entry = (waypointId = "w1") => journal.get(makerOf(waypointId)).entries.find(entry => entry.id === entries.get(waypointId))!;
  return { ...f, q, journal, link, submit, hire, entry, makerOf };
}

async function hireChecker(waypointIds = ["w1"], preSubmitted = waypointIds, options?: Parameters<typeof checkerQuest>[1]) {
  const f = await checkerQuest(waypointIds, options);
  for (const waypointId of preSubmitted) expect(await f.submit("First submission", waypointId)).not.toMatchObject({ isError: true });
  const warden = await f.hire();
  const target = () => f.k.store.runtime(warden.threadId).reviewTarget!;
  expect(warden.executionNotes).not.toContain(expect.stringContaining("checks are closed"));
  expect(target().localSnapshot?.commit).toBeDefined();
  const verify = (waypointId = "w1") => f.journal.runTool(warden.threadId, { action: "verify", threadId: f.makerOf(waypointId), id: f.entry(waypointId).id, evidence: [{ kind: "command", ref: command, detail: "Observed result", exitCode: 0 }] });
  return { ...f, entryId: f.entry().id, warden, target, verify };
}

it.skipIf(process.platform !== "darwin")("binds the Keeper's own submitted entry without editing an unowned waypoint", async () => {
  const f = await hireChecker(["w1"], ["w1"], { owner: null });
  expect(f.target().makerThreadId).toBe("lead");
  expect(f.k.quest(f.q.id).planVersion).toBe(1);
  expect(f.k.store.get("plans", `${f.q.id}:1`)?.waypoints[0]?.owner).toBeNull();
  expect(await f.verify()).not.toMatchObject({ isError: true });
  expect(f.k.summary(f.q.id).waypoints[0]?.state).toBe("verified");
  await vi.waitFor(() => expect(f.target().checks?.worktree).toBeUndefined());
});

it.each([["released", "warden"], ["live slot", "warden"], ["released", "keeper"], ["live slot", "keeper"]] as const)(
  "does not take over a %s Smith's journal entry for a %s check", async (assignment, check) => {
  const f = await checkerQuest(["w1"], { owner: null, check });
  putMemberFixture(f.k.store, "maker", { ...f.k.member("lead")!, threadId: "maker", classId: "smith", role: "member",
    keeperThreadId: "lead", boardQuestId: f.q.id, waypointId: assignment === "released" ? "w1" : "w2", repo: "project" });
  if (assignment === "live slot") {
    const plan = f.k.store.get("plans", `${f.q.id}:1`)!;
    f.k.store.put("plans", `${f.q.id}:1`, { ...plan, party: [...plan.party, { ...plan.party[0]!, classId: "smith" }] });
    f.k.store.patch("maker", { acceptedBriefWaypoints: { boardQuestId: f.q.id, waypointIds: ["w1"] } });
  }
  await f.journal.prepare("maker");
  const id = f.journal.linkWaypoint("maker", { boardQuestId: f.q.id, waypointId: "w1" }, "Smith work", "maker", { kind: "tavern" });
  expect(await f.journal.runTool("maker", { action: "done", id, evidence: [{ kind: "note", ref: "Smith made this", detail: "work", exitCode: null }] })).not.toMatchObject({ isError: true });
  if (assignment === "released") putMemberFixture(f.k.store, "maker", { engagement: "released" });
  expect(await f.submit("The Keeper also linked an entry")).not.toMatchObject({ isError: true });
  expect(f.k.summary(f.q.id).waypoints[0]?.owner).toBeNull();
  if (assignment === "released" && check === "warden") {
    const warden = await f.hire();
    expect(f.k.store.runtime(warden.threadId).reviewTarget?.makerThreadId).toBe("maker");
    await f.runtime.release("lead", warden.threadId, "Done with the fixture.");
  }
});

it("does not bind the Keeper as Warden subject while a brief-assigned Smith has yet to submit", async () => {
  const f = await checkerQuest(["w1"], { owner: null });
  putMemberFixture(f.k.store, "maker", { ...f.k.member("lead")!, threadId: "maker", classId: "smith", role: "member",
    keeperThreadId: "lead", boardQuestId: f.q.id, waypointId: "w2", repo: "project" });
  f.k.store.patch("maker", { acceptedBriefWaypoints: { boardQuestId: f.q.id, waypointIds: ["w1"] } });
  expect(await f.submit("The Keeper also linked an entry")).not.toMatchObject({ isError: true });
  expect(f.k.summary(f.q.id).waypoints[0]).toMatchObject({ owner: null, state: "planned" });
});

it.each(["skip", "outside"] as const)("does not treat a reopened %s receipt as Keeper-made work", async kind => {
  const f = await checkerQuest(["w1"], { owner: null });
  const link = { boardQuestId: f.q.id, waypointId: "w1" }, actor = { kind: "agent" as const, threadId: "lead" };
  const receipt = { link, keeperThreadId: "lead", title: "Waypoint receipt", actor, at: f.time(), ref: `test-${kind}`, reason: "Not a maker submission" };
  f.journal.recordWaypoint({ ...receipt, kind, entries: [] });
  const entry = f.journal.linkedEntries(f.q.id)[0]!;
  f.journal.recordWaypoint({ ...receipt, kind: "reopen", entries: [entry] });
  expect(f.journal.get("lead").entries.find(e => e.id === entry.id)).toMatchObject({ status: "todo", review: null });
  expect(f.k.summary(f.q.id).waypoints[0]?.owner).toBeNull();
  expect(await f.journal.runTool("lead", { action: "done", id: entry.id, evidence: [{ kind: "note", ref: "Receipt only", detail: "Not maker work", exitCode: null }] })).not.toMatchObject({ isError: true });
  expect(f.k.summary(f.q.id).waypoints[0]?.owner).toBeNull();
});

it("names the unbound waypoint, owner and remedy when it has no maker", async () => {
  const f = await checkerQuest(["w1"], { owner: null });
  await expect(f.hire()).rejects.toThrow(/w1 \(owner: none\): .*tavern_plan.*link.*journal entry.*w1/i);
});

it.skipIf(process.platform !== "darwin")("checks the commit named in evidence, excluding every untracked or modified file", async () => {
  const f = await checkerQuest();
  const commit = f.git(f.main, "rev-parse", "HEAD").trim();
  expect(await f.submit("Committed", "w1", [{ kind: "command", ref: command, detail: `Commit ${commit.slice(0, 8)}: checks passed`, exitCode: 0 }])).not.toMatchObject({ isError: true });
  expect(f.entry().submissionSubject).toBe(commit);
  f.git(f.main, "commit", "--allow-empty", "-m", "new HEAD");
  const before = identity(f), originalWorktrees = f.git(f.main, "worktree", "list", "--porcelain");
  const warden = await f.hire();
  const target = f.k.store.runtime(warden.threadId).reviewTarget!;
  const root = target.checks!.worktree!;
  expect(f.git(root, "rev-parse", "HEAD").trim()).toBe(commit);
  expect(f.git(root, "branch", "--show-current")).toBe("");
  expect(f.git(root, "status", "--porcelain")).toBe("");
  expect(existsSync(join(root, "new"))).toBe(false);
  expect(readFileSync(join(root, "tracked"), "utf8")).toBe("base\n");
  expect(identity(f)).toEqual(before);
  expect(await f.journal.runTool(warden.threadId, { action: "verify", threadId: "lead", id: f.entry().id, evidence: [{ kind: "command", ref: command, detail: "Observed result", exitCode: 0 }] })).not.toMatchObject({ isError: true });
  expect(f.entry().review?.evidence).toContainEqual(expect.objectContaining({ ref: commit }));
  await vi.waitFor(() => expect(existsSync(root)).toBe(false));
  expect(f.git(f.main, "worktree", "list", "--porcelain")).toBe(originalWorktrees);
  expect(identity(f)).toEqual(before);
});

it("does not treat short hex or numeric notes as commits but accepts a seven-digit object ID", () => {
  const note = (ref: string): Evidence[] => [{ kind: "note", ref, detail: "", exitCode: null }];
  expect(evidenceCommit(note("1200"))).toBeUndefined();
  expect(evidenceCommit(note("added"))).toBeUndefined();
  expect(evidenceCommit(note("1234567"))).toBe("1234567");
  expect(evidenceCommit(note("commit 1200"))).toBeUndefined();
});

it.each([
  ["Commit a new test", undefined],
  ["commit add docs", undefined],
  ["commit 1a2b3c4", "1a2b3c4"],
] as const)("parses %s as a commit only when it names at least seven hex characters", (text, expected) => {
  expect(evidenceCommit([{ kind: "note", ref: text, detail: "", exitCode: null }])).toBe(expected);
  expect(evidenceCommit([{ kind: "command", ref: command, detail: text, exitCode: 0 }])).toBe(expected);
});

it("rejects an unresolvable named commit at submission and explains how to fix it", async () => {
  const f = await checkerQuest();
  const missing = "ffffffff";
  f.git(f.main, "branch", missing);
  expect(await f.submit("Committed", "w1", [{ kind: "note", ref: `commit ${missing}`, detail: "Invalid object", exitCode: null }]))
    .toMatchObject({ isError: true, text: expect.stringMatching(/ffffffff.*resubmit.*commit <full hash>/i) });
  expect(f.entry().status).not.toBe("done");
});

it.skipIf(process.platform !== "darwin")("pins tracked-clean HEAD despite untracked metadata and ordinary hex notes", async () => {
  const f = await checkerQuest();
  f.git(f.main, "add", "-A"); f.git(f.main, "commit", "-qm", "submitted work");
  const commit = f.git(f.main, "rev-parse", "HEAD").trim();
  mkdirSync(join(f.main, ".bb", "press"), { recursive: true });
  writeFileSync(join(f.main, ".bb", "press", "composer.json"), "{}\n");
  expect(await f.submit("No commit in evidence", "w1", [{ kind: "note", ref: "added", detail: "Tests pass", exitCode: null }])).not.toMatchObject({ isError: true });
  expect(f.entry().submissionSubject).toBe(commit);
  f.git(f.main, "commit", "--allow-empty", "-m", "new HEAD");
  const warden = await f.hire();
  const target = f.k.store.runtime(warden.threadId).reviewTarget!;
  expect(target.localSnapshot?.commit).toBe(commit);
  expect(existsSync(join(target.checks!.worktree!, ".bb", "press", "composer.json"))).toBe(false);
  expect(existsSync(join(f.main, ".bb", "press", "composer.json"))).toBe(true);
  await f.runtime.release("lead", warden.threadId, "Finished checking.");
  await vi.waitFor(() => expect(existsSync(target.checks!.worktree!)).toBe(false));
});

it.skipIf(process.platform !== "darwin")("does not apply the Keeper's snapshot gate or commit to a different maker's linked work", async () => {
  const f = await hireChecker(["w1", "w2"], ["w1", "w2"], { secondMaker: true });
  const keeperSnapshot = f.target().localSnapshot!.commit;
  expect(await f.verify("w2")).not.toMatchObject({ isError: true });
  expect(f.entry("w2").review?.evidence).not.toContainEqual(expect.objectContaining({ ref: keeperSnapshot }));
  expect(await f.verify("w1")).not.toMatchObject({ isError: true });
  expect(f.entry("w1").review?.evidence).toContainEqual(expect.objectContaining({ ref: keeperSnapshot }));
});

it.skipIf(process.platform !== "darwin")("rebinds a Warden to a different maker's submitted commit on the second waypoint", async () => {
  const f = await hireChecker(["w1", "w2"], ["w1"], { secondMaker: true });
  const commit = f.git(f.worktree, "rev-parse", "HEAD").trim();
  expect(await f.submit("Committed", "w2", [{ kind: "note", ref: commit, detail: "Commit ready for review", exitCode: null }])).not.toMatchObject({ isError: true });
  expect(await f.verify("w2")).toMatchObject({ isError: true, text: expect.stringMatching(/w2.*maker.*exactly one.*waypointIds: \["w2"\]/i) });
  await f.runtime.tell("lead", f.warden.threadId, "Please check w2.", undefined, undefined, ["w2"]);
  expect(f.target().makerThreadId).toBe("maker");
  expect(f.target().checks?.worktree).toBe(f.worktree);
  expect(f.target().localSnapshot).toBeUndefined();
  expect(await f.verify("w1")).toMatchObject({ isError: true, text: expect.stringContaining("current checker snapshot") });
  expect(await f.verify("w2")).toMatchObject({ isError: true, text: expect.stringMatching(new RegExp(`w2.*maker.*${commit}.*tracked`, "i")) });
  f.git(f.worktree, "restore", "tracked");
  expect(await f.verify("w2")).not.toMatchObject({ isError: true });
  expect(f.entry("w2").review?.evidence).toContainEqual(expect.objectContaining({ ref: commit }));
});

it("rebriefs a non-Pi Warden without replacing the linked checkout and fences a stale HEAD", async () => {
  const f = await checkerQuest(["w1", "w2"], { secondMaker: true, wardenProvider: "claude-code" });
  const entryId = f.link("w2");
  const warden = await f.hire("w2");
  const target = () => f.k.store.runtime(warden.threadId).reviewTarget!;
  expect(target().checks?.worktree).toBe(f.worktree);
  mkdirSync(join(f.worktree, "deps"));
  writeFileSync(join(f.worktree, "deps", "fixture"), "keep dependencies\n");
  f.git(f.worktree, "add", "tracked"); f.git(f.worktree, "commit", "-qm", "Smith's submitted commit");
  const commit = f.git(f.worktree, "rev-parse", "HEAD").trim();
  expect(await f.submit("Commit ready", "w2", [{ kind: "note", ref: `commit ${commit.slice(0, 9)}`, detail: "Submitted", exitCode: null }])).not.toMatchObject({ isError: true });
  await expect(f.runtime.tell("lead", warden.threadId, "Check the Smith's commit.", undefined, undefined, ["w2"])).resolves.toMatchObject({ status: "delivered" });
  expect(target().localSnapshot).toBeUndefined();
  expect(target().checks?.worktree).toBe(f.worktree);
  expect(existsSync(join(f.worktree, "deps", "fixture"))).toBe(true);
  const verify = () => f.journal.runTool(warden.threadId, { action: "verify", threadId: "maker", id: entryId, evidence: [{ kind: "command", ref: command, detail: "Observed result", exitCode: 0 }] });
  f.git(f.worktree, "commit", "--allow-empty", "-m", "Other HEAD");
  expect(await verify()).toMatchObject({ isError: true, text: expect.stringMatching(new RegExp(`w2.*maker.*${commit}.*submit`, "i")) });
  f.git(f.worktree, "checkout", "--detach", commit);
  expect(await verify()).not.toMatchObject({ isError: true });
  expect(f.entry("w2").review?.evidence).toContainEqual(expect.objectContaining({ ref: commit }));
});

it.skipIf(process.platform !== "darwin")("delivers a rebrief with the missing snapshot explanation", async () => {
  const f = await hireChecker();
  const missing = vi.spyOn(f.scopes, "checkerChecks").mockResolvedValue({ checks: { commands: [command] }, problems: ["The maker checkout is missing"] });
  try {
    expect(await f.submit("New evidence for w1")).not.toMatchObject({ isError: true });
    await expect(f.runtime.tell("lead", f.warden.threadId, "Please check w1.", undefined, undefined, ["w1"]))
      .resolves.toMatchObject({ status: "delivered", checkerProblem: expect.stringContaining("maker checkout is missing") });
    expect(await f.verify()).toMatchObject({ isError: true, text: expect.stringContaining("current checker snapshot") });
  } finally { missing.mockRestore(); }
});

it.skipIf(process.platform !== "darwin")("does not verify two different submitted commits against one snapshot", async () => {
  const f = await hireChecker(["w1", "w2"], ["w1"], { prepare(f) {
    return [{ kind: "note", ref: `commit ${f.git(f.main, "rev-parse", "HEAD").trim()}`, detail: "First subject", exitCode: null }];
  } });
  const first = f.target().localSnapshot!.commit;
  f.git(f.main, "commit", "--allow-empty", "-m", "Second subject");
  const second = f.git(f.main, "rev-parse", "HEAD").trim();
  expect(await f.submit("Second subject", "w2", [{ kind: "note", ref: `commit ${second}`, detail: "Second subject", exitCode: null }])).not.toMatchObject({ isError: true });
  expect(await f.verify("w2")).toMatchObject({ isError: true, text: expect.stringContaining("current checker snapshot") });
  expect(await f.verify("w1")).not.toMatchObject({ isError: true });
  expect(f.entry("w1").review?.evidence).toContainEqual(expect.objectContaining({ ref: first }));
  await vi.waitFor(() => expect(f.target().checks?.worktree).toBeUndefined());
  await f.runtime.tell("lead", f.warden.threadId, "Please check w2.", undefined, undefined, ["w2"]);
  expect(f.target().localSnapshot?.commit).toBe(second);
  expect(await f.verify("w2")).not.toMatchObject({ isError: true });
  expect(f.entry("w2").review?.evidence).toContainEqual(expect.objectContaining({ ref: second }));
});

it.skipIf(process.platform !== "darwin")("records the commit on verdicts and rebinds a revised submission", async () => {
  const f = await hireChecker(), first = f.target();
  const proof = [{ kind: "command" as const, ref: command, detail: "Observed result", exitCode: 0 }];
  const entry = () => f.journal.get("lead").entries.find(entry => entry.id === f.entryId)!;
  expect(await f.journal.runTool(f.warden.threadId, { action: "reject", threadId: "lead", id: f.entryId, reason: "Needs a correction" })).not.toMatchObject({ isError: true });
  expect(entry().review?.evidence).toContainEqual(expect.objectContaining({ ref: first.localSnapshot!.commit }));
  await vi.waitFor(() => expect(existsSync(first.checks!.worktree!)).toBe(false), { timeout: 5000 });
  writeFileSync(join(f.main, "new"), "resubmitted\n");
  expect(await f.submit("Revised submission")).not.toMatchObject({ isError: true });
  const verify = () => f.journal.runTool(f.warden.threadId, { action: "verify", threadId: "lead", id: f.entryId, evidence: proof });
  expect(await verify()).toMatchObject({ isError: true, text: expect.stringContaining("current checker snapshot") });
  await f.runtime.tell("lead", f.warden.threadId, "Please check the revised submission.");
  const second = f.target();
  expect(second.localSnapshot?.commit).not.toBe(first.localSnapshot!.commit);
  expect(readFileSync(join(second.checks!.worktree!, "new"), "utf8")).toBe("resubmitted\n");
  expect(await verify()).not.toMatchObject({ isError: true });
  expect(entry().review?.evidence).toContainEqual(expect.objectContaining({ ref: second.localSnapshot!.commit }));
  await vi.waitFor(() => expect(existsSync(second.checks!.worktree!)).toBe(false), { timeout: 5000 });
});

it.skipIf(process.platform !== "darwin")("refuses a resubmission against an old snapshot that is still open", async () => {
  const f = await hireChecker(), first = f.target();
  writeFileSync(join(f.main, "new"), "changed while the snapshot was open\n");
  expect(await f.submit("New evidence")).not.toMatchObject({ isError: true });
  expect(f.target()).toEqual(first);
  expect(existsSync(first.checks!.worktree!)).toBe(true);
  expect(await f.verify()).toMatchObject({ isError: true, text: expect.stringContaining("current checker snapshot") });
  expect(f.entry().status).toBe("done");
});

it.skipIf(process.platform !== "darwin")("verifies two Keeper-made waypoints in one Warden's initial snapshot", async () => {
  const f = await hireChecker(["w1", "w2"]), first = f.target();
  expect(f.k.checkerWaypoints(f.warden.threadId)).toEqual(["w1", "w2"]);
  expect(await f.verify("w2")).not.toMatchObject({ isError: true });
  expect(existsSync(first.checks!.worktree!)).toBe(true);
  expect(await f.verify("w1")).not.toMatchObject({ isError: true });
  for (const waypoint of ["w1", "w2"]) expect(f.entry(waypoint).review?.evidence).toContainEqual(expect.objectContaining({ ref: first.localSnapshot!.commit }));
  await vi.waitFor(() => expect(existsSync(first.checks!.worktree!)).toBe(false), { timeout: 5000 });
});

it.skipIf(process.platform !== "darwin")("rebriefs the same Warden to check a submission on its second waypoint", async () => {
  const f = await hireChecker(["w1", "w2"], ["w1"]), first = f.target();
  expect(await f.verify("w1")).not.toMatchObject({ isError: true });
  await vi.waitFor(() => expect(existsSync(first.checks!.worktree!)).toBe(false), { timeout: 5000 });
  writeFileSync(join(f.main, "new"), "second waypoint\n");
  expect(await f.submit("Second waypoint", "w2")).not.toMatchObject({ isError: true });
  await f.runtime.tell("lead", f.warden.threadId, "Please check w2.", undefined, undefined, ["w2"]);
  const second = f.target();
  expect(second.localSnapshot?.commit).not.toBe(first.localSnapshot!.commit);
  expect(await f.verify("w2")).not.toMatchObject({ isError: true });
  expect(f.entry("w2").review?.evidence).toContainEqual(expect.objectContaining({ ref: second.localSnapshot!.commit }));
  await vi.waitFor(() => expect(existsSync(second.checks!.worktree!)).toBe(false), { timeout: 5000 });
});

it.skipIf(process.platform !== "darwin")("refuses a missing snapshot and rebinds it on rebrief without a changed submission", async () => {
  const f = await hireChecker(), first = f.target();
  await f.scopes.checkerSnapshots.remove(first.localSnapshot!.id);
  expect(f.target()).toEqual(first);
  expect(await f.verify()).toMatchObject({ isError: true, text: expect.stringContaining("current checker snapshot") });
  await f.runtime.tell("lead", f.warden.threadId, "Please check the submission.");
  const second = f.target();
  expect(second.localSnapshot?.id).not.toBe(first.localSnapshot!.id);
  expect(await f.verify()).not.toMatchObject({ isError: true });
  await vi.waitFor(() => expect(existsSync(second.checks!.worktree!)).toBe(false), { timeout: 5000 });
});

it.skipIf(process.platform !== "darwin")("keeps an active snapshot on startup and removes it on Warden release", async () => {
  const f = await hireChecker(), root = f.target().checks!.worktree!;
  await f.runtime.reconcile();
  expect(existsSync(root)).toBe(true);
  await f.runtime.release("lead", f.warden.threadId, "Another Warden will check this.");
  await vi.waitFor(() => expect(existsSync(root)).toBe(false), { timeout: 5000 });
});
