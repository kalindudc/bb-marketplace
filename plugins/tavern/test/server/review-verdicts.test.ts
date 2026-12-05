import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { checkCheckout, makerHistory } from "../../src/host/check-checkout.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { readLedger } from "../../src/store/ledger.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { scratchRepo } from "../fixtures/scratch.ts";

async function fixture() {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  const root = mkdtempSync(join(tmpdir(), "r262-verdict-"));
  const { cwd } = scratchRepo(root);
  unlinkSync(join(cwd, "fixture.txt"));
  const makerPath = join(root, "maker");
  execFileSync("git", ["worktree", "add", "--detach", makerPath], { cwd, stdio: "pipe" });
  const keeper = "thr_keeper", checker = "thr_warden", maker = "thr_smith";
  const { questId } = createQuest(db, { kind: "quest", title: "Test", shortName: "test", mandate: "Test",
    keeper: { name: "Wren", threadId: keeper } }, 0);
  insertWorker(db, { threadId: checker, questId, name: "Rook", job: "warden", family: "claude", brief: "Check" });
  insertWorker(db, { threadId: maker, questId, name: "Juno", job: "smith", family: "gpt", brief: "Make" });
  let makerEnvironment = "env_maker";
  harness.sdk.stub("threads.get", async ({ threadId }) => makeThreadResponse({ id: threadId, environmentId: threadId === maker ? makerEnvironment : "env_checker", projectId: "proj_test" }));
  harness.sdk.stub("environments.get", async ({ environmentId }) => ({ path: environmentId === "env_checker" || environmentId === "env_alias" ? cwd : makerPath, isGitRepo: true, projectId: "proj_test", hostId: "host_test" }) as never);
  harness.sdk.stub("threads.defaultExecutionOptions", async ({ threadId }) => ({
    model: threadId === maker ? "openai/gpt-6.1-sol" : "anthropic/claude-sonnet-5-5",
  }) as never);
  bb.hosts.experimental_client = (() => ({
    call: (method: string, { path, commit, checkerPath, tree }: { path: string; commit: string; checkerPath?: string; tree?: string }) =>
      method === "checkCheckout" ? checkCheckout(path, commit) : makerHistory(path, commit, checkerPath, tree),
  })) as unknown as typeof bb.hosts.experimental_client;
  const call = (name: string, args: object, threadId: string) => harness.behavior.callAgentTool(`tavern_${name}`, args, { threadId });
  return { bb, harness, db, root, cwd, keeper, checker, maker, makerPath, questId, call,
    setMakerEnvironment: (id: string) => { makerEnvironment = id; },
    dispose: async () => { rmSync(root, { recursive: true, force: true }); await harness.lifecycle.dispose(); } };
}

it("refuses a Warden-only commit when the Warden names the Smith as maker", async () => {
  const f = await fixture();
  try {
    // The Warden edits and commits in its own checkout, then names the Smith as the maker.
    writeFileSync(join(f.cwd, "warden-fix.txt"), "fix by the Warden\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: f.cwd, encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: f.root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
    git("add", "-A");
    git("-c", "user.name=Warden", "-c", "user.email=w@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "Warden fix");
    const commit = git("rev-parse", "HEAD").trim();
    await expect(f.call("report", { status: "done", summary: "Checked", evidence: "Tests pass",
      verdict: { result: "verified", maker: f.maker, commit } }, f.checker)).rejects.toThrow(/maker.+history/);
    expect(readLedger(f.db, f.questId, "verdicts").items).toEqual([]);
  } finally { await f.dispose(); }
});

it("accepts a commit in the maker worktree's HEAD reflog after the maker switches away", async () => {
  const f = await fixture();
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
      cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: f.root, GIT_CONFIG_GLOBAL: "/dev/null" },
    }).trim();
    const base = git(f.makerPath, "rev-parse", "HEAD");
    git(f.makerPath, "-c", "user.name=Maker", "-c", "user.email=m@example.com", "-c", "commit.gpgsign=false",
      "commit", "--allow-empty", "-m", "Made the change");
    const commit = git(f.makerPath, "rev-parse", "HEAD");
    git(f.makerPath, "switch", "--detach", base);
    git(f.cwd, "switch", "--detach", commit);
    expect(await f.call("report", { status: "done", summary: "Checked", evidence: "Tests pass",
      verdict: { result: "verified", maker: f.maker, commit } }, f.checker)).toContain('"makerConfirmed":true');
  } finally { await f.dispose(); }
});

it("binds replayed commits in separate clones to their common maker tree", async () => {
  const f = await fixture();
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
      cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: f.root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
    const clone = join(f.root, "clone");
    git(f.cwd, "clone", "--quiet", "--local", f.cwd, clone);
    const commitIn = (cwd: string, name: string) => {
      writeFileSync(join(cwd, "feature.txt"), "one change\n");
      git(cwd, "add", "feature.txt");
      git(cwd, "-c", `user.name=${name}`, "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "Placed change");
      return git(cwd, "rev-parse", "HEAD");
    };
    const makerCommit = commitIn(clone, "Maker");
    const commit = commitIn(f.cwd, "Replayer");
    const tree = git(f.cwd, "rev-parse", "HEAD^{tree}");
    expect(makerCommit).not.toBe(commit);
    expect(git(clone, "rev-parse", "HEAD^{tree}")).toBe(tree);
    f.harness.sdk.stub("environments.get", async ({ environmentId }) => ({
      path: environmentId === "env_checker" ? f.cwd : clone, hostId: environmentId,
      isGitRepo: true, projectId: "proj_test",
    }) as never);
    const result = await f.call("report", { status: "done", summary: "Checked", evidence: "Tests pass",
      verdict: { result: "verified", maker: f.maker, commit } }, f.checker);
    expect(JSON.parse(result as string).verdict).toMatchObject({ commit, tree, makerConfirmed: true });
    expect(readLedger(f.db, f.questId, "verdicts").items).toMatchObject([{ commit, tree }]);
  } finally { await f.dispose(); }
});

it("a maker from another quest is refused (pins verdicts.ts maker.questId check)", async () => {
  const f = await fixture();
  try {
    const other = createQuest(f.db, { kind: "quest", title: "Other", shortName: "other", mandate: "Other",
      keeper: { name: "Ivy", threadId: "thr_keeper2" } }, 0);
    insertWorker(f.db, { threadId: "thr_smith2", questId: other.questId, name: "Fen", job: "smith", family: "gpt", brief: "Make" });
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: f.cwd, encoding: "utf8" }).trim();
    await expect(f.call("report", { status: "done", summary: "Checked", evidence: "Tests pass",
      verdict: { result: "verified", maker: "thr_smith2", commit } }, f.checker)).rejects.toThrow(/in this quest/);
  } finally { await f.dispose(); }
});

it("a released Warden cannot record a verdict (pins canReport fenced check)", async () => {
  const f = await fixture();
  try {
    f.db.prepare("UPDATE workers SET state = 'released' WHERE thread_id = ?").run(f.checker);
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: f.cwd, encoding: "utf8" }).trim();
    await expect(f.call("report", { status: "done", summary: "Checked", evidence: "Tests pass",
      verdict: { result: "verified", maker: f.maker, commit } }, f.checker)).rejects.toThrow(/active worker/);
    await expect(f.call("report", { status: "done", summary: "x" }, f.checker)).rejects.toThrow(/active worker/);
  } finally { await f.dispose(); }
});

it.each(["env_checker", "env_alias"])("refuses to record a verdict when the maker shares the Warden's checkout (%s)", async (environment) => {
  const f = await fixture();
  try {
    f.setMakerEnvironment(environment);
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: f.cwd, encoding: "utf8" }).trim();
    await expect(f.call("report", { status: "done", summary: "Checked", evidence: "Tests pass",
      verdict: { result: "verified", maker: f.maker, commit } }, f.checker)).rejects.toThrow(/same checkout/);
  } finally { await f.dispose(); }
});

it("does not run the checkout's configured filesystem monitor when reading status", async () => {
  const f = await fixture();
  try {
    const monitor = join(f.root, "monitor"), called = join(f.root, "monitor-called");
    writeFileSync(monitor, `#!/bin/sh\ntouch '${called}'\n`, { mode: 0o700 });
    execFileSync("git", ["config", "core.fsmonitor", monitor], { cwd: f.cwd });
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: f.cwd, encoding: "utf8" }).trim();
    expect((await checkCheckout(f.cwd, commit)).status).toBe("clean");
    expect(existsSync(called)).toBe(false);
  } finally { await f.dispose(); }
});

it("does not execute repository clean or process filters even when tracked files are dirty", async () => {
  const f = await fixture();
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: f.cwd, encoding: "utf8" }).trim();
    const called = join(f.root, "filter-called");
    writeFileSync(join(f.cwd, ".gitattributes"), "README.md filter=example\n");
    writeFileSync(join(f.cwd, "README.md"), "original\n");
    git("add", ".gitattributes", "README.md");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "Track filtered file");
    writeFileSync(join(f.cwd, "README.md"), "dirty file\n");
    git("config", "filter.example.clean", `touch '${called}'; cat`);
    git("config", "filter.example.process", `touch '${called}'; exit 1`);
    git("config", "filter.example.required", "true");
    expect((await checkCheckout(f.cwd, git("rev-parse", "HEAD"))).status).toBe("dirty");
    expect(existsSync(called)).toBe(false);
  } finally { await f.dispose(); }
});

it("records an unreadable maker checkout as unconfirmed in the response and ledger", async () => {
  const f = await fixture();
  try {
    rmSync(f.makerPath, { recursive: true });
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: f.cwd, encoding: "utf8" }).trim();
    expect(await f.call("report", { status: "done", summary: "Checked", evidence: "Tests pass",
      verdict: { result: "verified", maker: f.maker, commit } }, f.checker)).toContain('"independence":"maker unconfirmed"');
    expect(readLedger(f.db, f.questId, "verdicts").items).toMatchObject([{ commit, independence: "maker unconfirmed" }]);
  } finally { await f.dispose(); }
});
