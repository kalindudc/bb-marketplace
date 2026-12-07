import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { matchCommand } from "../../src/core/matcher.ts";
import { readHeld } from "../../src/store/held-acts.ts";
import { readHistory } from "../../src/store/history.ts";
import { grantDirectory, recordGuardCall } from "../../src/guard/grants-file.ts";

function fixture() {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const send = vi.fn<typeof bb.sdk.threads.send>().mockResolvedValue({ ok: true, delivery: "sent", messageSequence: 1 });
  const threads = new Map<string, ReturnType<typeof makeThreadResponse>>();
  const keeper = makeThreadResponse({ id: "thr_keeper", providerId: "pi", projectId: "proj_demo", environmentId: "env_demo" });
  threads.set(keeper.id, keeper);
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_demo" }));
  harness.sdk.stub("threads.get", async ({ threadId }) => threads.get(threadId)!);
  harness.sdk.stub("threads.send", send);
  harness.sdk.stub("threads.stop", async () => ({ ok: true }));
  harness.sdk.stub("threads.experimental_listCascade", async ({ threadIds }: { threadIds: readonly string[] }) => ({
    threads: threadIds.map(threadId => ({ threadId, cascadeThreadIds: [] })),
  }));
  harness.sdk.stub("threads.experimental_listDescendants", async ({ threadIds }: { threadIds: readonly string[] }) => ({
    threads: threadIds.map(threadId => ({ threadId, descendantIds: [] })),
  }));
  harness.sdk.stub("threads.archive", async ({ threadId }) => {
    threads.get(threadId)!.archivedAt = now;
    return { ok: true, archivedThreadIds: [threadId] };
  });
  harness.sdk.stub("threads.update", async ({ threadId, parentThreadId }) => {
    const thread = { ...threads.get(threadId)!, parentThreadId: parentThreadId ?? null };
    threads.set(threadId, thread);
    return thread;
  });
  harness.sdk.stub("threads.queuedMessages.list", async () => []);
  harness.sdk.stub("environments.get", async ({ environmentId }) => ({ path: `/fixture/${environmentId}`, isGitRepo: true, projectId: "proj_demo", hostId: "host_demo" }) as never);
  harness.sdk.stub("threads.defaultExecutionOptions", async ({ threadId }) => ({
    model: threadId === "thr_warden" ? "fixture/claude-sonnet" : "fixture/gpt-example",
  }) as never);
  bb.hosts.experimental_client = (() => ({ call: async (method: string) => method === "makerHistory" ? "ancestor" : "clean" })) as unknown as typeof bb.hosts.experimental_client;
  const db = registerTavern(bb, TAVERN);
  const dataDir = join(bb.server.experimental_dataDir, "plugins", TAVERN.pluginId);
  const dispatch = harness.inspection.registrations.hooks["message.dispatch"]!;
  let useThreadId: string;
  harness.sdk.stub("threads.spawn", async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
    const thread = makeThreadResponse({ ...keeper, id: useThreadId, status: "pending", parentThreadId: input.parentThreadId ?? null,
      environmentId: input.parentThreadId ? `env_${useThreadId}` : keeper.environmentId,
      originPluginId: TAVERN.pluginId });
    const result = await dispatch(makeMessageDispatchHookContext({ thread, requestedExecution: { providerId: "pi" },
      experimental_submission: input.pluginSubmission ?? null }));
    expect(result.action).toBe(input.parentThreadId ? "proceed" : "wait");
    threads.set(thread.id, thread);
    return thread;
  });
  const rpc = harness.behavior.callRpc;
  const tool = (id: string, input: object, threadId = keeper.id) => harness.behavior.callAgentTool(`tavern_${id}`, input, { threadId });
  const start = async () => {
    const { quest } = await rpc("quest.start", { goal: "Deliver the fixture", threadId: keeper.id }) as { quest: { questId: `qst_${string}` } };
    return quest.questId;
  };
  const hire = async (job: "smith" | "warden") => {
    useThreadId = `thr_${job}`;
    await tool("hire", { job, brief: "Check the fixture" });
    return useThreadId;
  };
  const replace = async (questId: string) => {
    useThreadId = "thr_replacement";
    const { threadId } = await rpc("quest.replaceKeeper", { questId, reason: "Fresh context" }) as { threadId: string };
    return threadId;
  };
  const sweep = async (afterMs = 0) => {
    now += afterMs;
    const controller = new AbortController();
    const service = harness.inspection.registrations.services.find(({ name }) => name === "outbox")!;
    const done = service.start(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await done;
  };
  async function hold(worker: string, pr: number) {
    const match = matchCommand(`gh pr comment ${pr} --body 'fixture'`, { cwd: "/fixture" });
    expect(match.kind).toBe("send");
    if (match.kind === "none") throw new Error("Expected an exact fixture act");
    recordGuardCall(grantDirectory(dataDir, worker), { threadId: worker, decision: "held", recordId: randomUUID(), at: now, match });
    return JSON.parse(await tool("grant", { digest: match.act.digest }, worker) as string) as { id: string; state: string };
  }
  return { db, harness, tool, start, hire, replace, sweep, send, threads, keeper, rpc, hold };
}

let f: ReturnType<typeof fixture>;
beforeEach(() => { vi.useFakeTimers(); f = fixture(); });
afterEach(async () => { await f.harness.lifecycle.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });

it("starts, plans, hires, reports, replaces the Keeper, verifies and closes on the same ledger", async () => {
  const questId = await f.start();
  const commit = "a".repeat(40);
  await f.tool("plan", { basedOn: 0, section: "doneWhen", id: "check", text: "Tests pass" });
  await f.tool("plan", { basedOn: 1, section: "deliverables", id: "fixture", text: "Fixture commit" });
  const maker = await f.hire("smith");
  const checker = await f.hire("warden");
  await f.tool("report", { status: "done", summary: "Built it", evidence: commit }, maker);
  const next = await f.replace(questId);
  await f.sweep(120_001);
  expect(f.send).not.toHaveBeenCalled();
  await f.harness.behavior.emitThreadEvent("thread.active", { thread: f.threads.get(next)! });
  await f.sweep();
  expect(f.threads.get(maker)?.parentThreadId).toBe(next);
  expect(f.threads.get(checker)?.parentThreadId).toBe(next);
  expect(f.send.mock.calls.map(([call]) => call.threadId)).toEqual([next]);
  expect(JSON.stringify(f.send.mock.calls)).toContain("Built it");
  await f.tool("report", { status: "done", summary: "Verified it", evidence: "Tests passed",
    verdict: { result: "verified", maker, commit, deliverable: "fixture" } }, checker);
  expect(await f.tool("ledger", { section: "plan" }, next)).toContain('"state":"seen"');
  const verdict = String(f.db.prepare("SELECT id FROM verdicts").pluck().get());
  expect(await f.tool("close", { summary: "Finished", doneWhen: [{ id: "check", evidence: verdict }], notDone: "None" }, next))
    .toContain("::tavern-ask");
  const [ask] = await f.rpc("ask.list", { questId }) as { id: string; version: number; why: string }[];
  expect(ask.why).toContain("met, verified Warden verdict");
  await f.rpc("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option: 1 } });
  await f.sweep();
  expect(f.harness.inspection.sdk.callsTo("threads.archive")).toEqual([[{ threadId: maker }], [{ threadId: checker }]]);
  expect(readHistory(f.db, questId, 6)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "quest-closed",
    detail: expect.objectContaining({ observed: expect.objectContaining({ verdicts: [expect.objectContaining({ commit, result: "verified" })] }) }),
  })]));
});

it("grants one held act, declines another, and escalates a third for the named button", async () => {
  await f.start();
  const maker = await f.hire("smith");
  const approve = await f.hold(maker, 101);
  const decline = await f.hold(maker, 102);
  const escalate = await f.hold(maker, 103);
  for (const [row, decision] of [[approve, "approve"], [decline, "decline"], [escalate, "escalate"]] as const) {
    await f.tool("grant", { id: row.id, decision, check: "Fixture destination checked" });
  }
  expect(readHeld(f.db, approve.id)?.state).toBe("approved");
  expect(readHeld(f.db, decline.id)?.state).toBe("declined");
  expect(readHeld(f.db, escalate.id)?.state).toBe("escalated");
  const ask = await f.rpc("ask.get", { heldThreadId: f.keeper.id }) as { id: string; version: number };
  const input = { id: ask.id, version: ask.version, answer: { action: "approve" } };
  await expect(f.rpc("ask.answer", input)).resolves.toMatchObject({ status: "answered" });
  await expect(f.rpc("ask.answer", input)).rejects.toThrow(/Already answered/);
});

it("holds a final worker failure during a pause, wakes once on resume, and sends no timer-driven turns", async () => {
  const questId = await f.start();
  const maker = await f.hire("smith");
  const failed = { ...f.threads.get(maker)!, status: "error" as const, runtime: { ...f.keeper.runtime, displayStatus: "error" as const } };
  f.threads.set(maker, failed);
  await f.harness.behavior.emitThreadEvent("thread.failed", { thread: failed, error: "Fixture failure" });
  await f.rpc("pause.pause", { questId });
  await f.sweep(6_000);
  expect(readHistory(f.db, questId, 1)[0]).toMatchObject({ kind: "thread-failed", detail: { threadId: maker } });
  expect(f.send).not.toHaveBeenCalled();
  await f.rpc("pause.resume", { questId });
  await f.sweep();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(f.send.mock.calls)).toContain("Fixture failure");
  await f.sweep(24 * 60 * 60_000);
  expect(f.send).toHaveBeenCalledTimes(1);
});
