import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { checkCheckout, makerHistory } from "../../src/host/check-checkout.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { readLedger } from "../../src/store/ledger.ts";
import { workerChains } from "../../src/store/work-chain.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { scratchRepo } from "../fixtures/scratch.ts";

it("only records a Warden verdict for another quest member at a clean, exact commit", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  const root = mkdtempSync(join(tmpdir(), "tavern-verdict-"));
  try {
    const { cwd } = scratchRepo(root);
    unlinkSync(join(cwd, "fixture.txt"));
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
    const makerPath = join(root, "maker");
    execFileSync("git", ["worktree", "add", "--detach", makerPath], { cwd, stdio: "pipe" });
    const keeper = "thr_keeper";
    const checker = "thr_warden";
    const maker = "thr_smith";
    const quest = createQuest(db, { kind: "quest", title: "Test", shortName: "test", mandate: "Test",
      keeper: { name: "Wren", threadId: keeper } }, 0);
    const { questId } = quest;
    insertWorker(db, { threadId: checker, questId, name: "Rook", job: "warden", family: "claude", brief: "Check" });
    insertWorker(db, { threadId: maker, questId, name: "Juno", job: "smith", family: "gpt", brief: "Make" });
    harness.sdk.stub("threads.get", async ({ threadId }) => makeThreadResponse({
      id: threadId, environmentId: threadId === maker ? "env_maker" : "env_checker", projectId: "proj_test",
    }));
    harness.sdk.stub("environments.get", async ({ environmentId }) => ({ path: environmentId === "env_maker" ? makerPath : cwd, isGitRepo: true,
      projectId: "proj_test", hostId: "host_test" }) as never);
    let makerModel = "openai/gpt-6.1-sol";
    harness.sdk.stub("threads.defaultExecutionOptions", async ({ threadId }) => ({
      model: threadId === maker ? makerModel : "anthropic/claude-sonnet-5-5",
    }) as never);
    bb.hosts.experimental_client = (() => ({
      call: (method: string, { path, commit, checkerPath, tree }: { path: string; commit: string; checkerPath?: string; tree?: string }) =>
        method === "checkCheckout" ? checkCheckout(path, commit) : makerHistory(path, commit, checkerPath, tree),
    })) as unknown as typeof bb.hosts.experimental_client;
    const call = (name: string, args: object, threadId: string) =>
      harness.behavior.callAgentTool(`tavern_${name}`, args, { threadId });
    const add = JSON.parse(await harness.behavior.callAgentTool("journal", { action: "add", text: "Deliver" }, { threadId: maker }) as string);
    await harness.behavior.callAgentTool("journal", { action: "done", id: add.id }, { threadId: maker });
    await call("plan", { basedOn: 0, section: "deliverables", id: "deliver", text: "Deliver" }, keeper);
    const args = { status: "done", summary: "Checked", evidence: "Tests pass",
      verdict: { result: "verified", maker, commit, entry: add.id, deliverable: "deliver" } };
    await expect(call("report", args, maker)).rejects.toThrow(/Only a Warden/);
    await expect(call("report", { ...args, verdict: { ...args.verdict, maker: checker } }, checker)).rejects.toThrow(/own work/);
    await expect(call("report", { ...args, verdict: { ...args.verdict, maker: "thr_elsewhere" } }, checker)).rejects.toThrow(/in this quest/);
    await expect(call("report", { ...args, verdict: { ...args.verdict, commit: "a".repeat(40) } }, checker)).rejects.toThrow(/HEAD/);
    const dirty = join(cwd, "untracked");
    writeFileSync(dirty, "x");
    await expect(call("report", args, checker)).rejects.toThrow(/not clean/);
    unlinkSync(dirty);
    await expect(call("report", { ...args, verdict: { ...args.verdict, deliverable: "missing" } }, checker)).rejects.toThrow(/does not exist/);
    expect(readLedger(db, questId, "verdicts").items).toHaveLength(0);
    db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, state, updated_at)
      VALUES (?, 'change', 'pr', 'Change', 'main', 'in-review', 0)`).run(questId);
    const observe = db.prepare(`INSERT INTO forge_events (quest_id, item, event_id, kind, observed_at, at, actor, summary, text, woke, change_head)
      VALUES (?, 'change', ?, 'state', ?, 0, '', '', '', 0, ?)`);
    observe.run(questId, "before", 1, commit);
    const first = JSON.parse(await call("report", args, checker) as string);
    expect(first.verdict.independence).toBe("independent");
    await call("tell", { threadId: checker, message: "Check it again.", recheck: true, from: [first.id] }, keeper);
    expect(db.prepare("SELECT detail FROM history WHERE kind = 'worker-told'").pluck().all())
      .toEqual([JSON.stringify({ threadId: checker, by: keeper, text: "Check it again.", recheck: true, from: [first.id], verdict: first.verdict.id })]);
    execFileSync("git", ["commit", "--allow-empty", "-m", "Fix the sample"], { cwd, stdio: "pipe" });
    const fixed = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
    execFileSync("git", ["checkout", "--detach", fixed], { cwd: makerPath, stdio: "pipe" });
    observe.run(questId, "after", 2, fixed);
    const followup = JSON.parse(await call("report", { ...args, verdict: { result: "verified", maker, commit: fixed } }, checker) as string);
    expect(followup.verdict).toMatchObject({ workItem: "change", supersedes: first.verdict.id, at: expect.any(Number) });
    expect(workerChains(db, questId).get(checker)).toEqual([[{
      id: first.verdict.id, before: commit, first: "verified", after: fixed, last: "verified", requests: ["Check it again."],
    }]]);
    expect(db.prepare("SELECT summary, evidence FROM reports WHERE id = ?").get(first.id)).toEqual({ summary: "Checked", evidence: "Tests pass" });
    expect(readLedger(db, questId, "verdicts").items).toMatchObject([
      { commit: fixed, workItem: "change", supersedes: first.verdict.id },
      { commit, workItem: "change", journalEntry: add.id, deliverable: "deliver", makerThreadId: maker, checkerThreadId: checker, independence: "independent" },
    ]);
    expect(readLedger(db, questId, "plan").items).toMatchObject([{ id: "deliver", state: "seen" }]);
    expect(db.prepare("SELECT entries FROM journal WHERE thread_id = ?").pluck().get(maker)).toContain('"status":"verified"');
    for (const [model, label] of [["other/claude-opus", "same family"], ["opaque/model", "unknown family"]]) {
      makerModel = model;
      expect(await call("report", { ...args, verdict: { result: "rejected", maker, commit: fixed } }, checker))
        .toContain(`"independence":"${label}"`);
    }
    expect(await call("report", { status: "done", summary: "Checked my changes", evidence: "Tests pass" }, keeper))
      .toContain("author evidence, not independent");
    expect(readLedger(db, questId, "verdicts").items).toHaveLength(4);
  } finally {
    rmSync(root, { recursive: true, force: true });
    await harness.lifecycle.dispose();
  }
});
