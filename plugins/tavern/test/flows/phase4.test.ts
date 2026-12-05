import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import type { QuestId } from "../../src/core/ids.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { readCharter } from "../../src/store/probes.ts";
import { listQuests } from "../../src/store/quests.ts";
import { readSlot } from "../../src/store/slots.ts";

it("opens an outpost only after a yes, passes a raven through a linked quest, and replaces the outpost Keeper", async () => {
  vi.useFakeTimers();
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  const threads = new Map<string, ReturnType<typeof makeThreadResponse>>();
  const sends = vi.fn<typeof bb.sdk.threads.send>().mockResolvedValue({ ok: true, delivery: "sent", messageSequence: 1 });
  const rpc = harness.behavior.callRpc;
  const tool = async (threadId: string, name: string, input: object) =>
    harness.behavior.callAgentTool(`tavern_${name}`, input, { threadId });
  const outposts = () => listQuests(db).filter(quest => quest.kind === "outpost");
  const assertDelivery = (target: string, event: string) => expect(sends.mock.calls.some(([{ threadId, input }]) =>
    threadId === target && input.some(row => row.type === "text" && row.text.includes(event))), `Expected ${event} on ${target}`).toBe(true);
  const sweep = async (ms = 0) => {
    vi.setSystemTime(Date.now() + ms);
    const controller = new AbortController();
    const service = harness.inspection.registrations.services.find(({ name }) => name === "outbox")!;
    const running = service.start(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await running;
  };
  const answer = async (questId: QuestId) => {
    const [card] = await rpc("ask.list", { questId }) as { id: string; version: number }[];
    await rpc("ask.answer", { id: card.id, version: card.version, answer: { action: "option", option: 1 } });
  };
  bb.hosts.experimental_client = (() => ({ call: async () => undefined })) as unknown as typeof bb.hosts.experimental_client;
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_fixture" }));
  harness.sdk.stub("threads.get", async ({ threadId }) => threads.get(threadId)!);
  harness.sdk.stub("threads.send", sends);
  harness.sdk.stub("threads.stop", async () => ({ ok: true }));
  harness.sdk.stub("threads.queuedMessages.list", async () => []);
  const dispatch = harness.inspection.registrations.hooks["message.dispatch"]!;
  let lastPrompt = "";
  harness.sdk.stub("threads.spawn", async ({ projectId, parentThreadId, pluginSubmission, prompt }) => {
    const thread = makeThreadResponse({ id: `thr_fixture${threads.size + 1}`, projectId,
      parentThreadId: parentThreadId ?? null, status: "pending", providerId: "pi", originPluginId: TAVERN.pluginId });
    lastPrompt = prompt!;
    threads.set(thread.id, thread);
    const result = await dispatch(makeMessageDispatchHookContext({ thread, input: { text: prompt! },
      requestedExecution: { providerId: "pi" }, attempt: "start-turn", experimental_submission: pluginSubmission ?? null }));
    expect(["proceed", "wait"], JSON.stringify(result)).toContain(result.action);
    return thread;
  });
  try {
    const { quest: { questId: homeId }, keeper: { threadId: home } } = await rpc("home.start", { projectId: "proj_fixture" }) as {
      quest: { questId: QuestId }; keeper: { threadId: string };
    };
    const charter = JSON.stringify({ instructions: "Watch the docs", paths: ["docs/**"] });
    expect(await tool(home, "start", { charter })).toContain("::tavern-ask");
    await sweep();
    expect(outposts()).toEqual([]);
    await answer(homeId);
    await sweep();
    expect(outposts()).toHaveLength(1);
    const [{ questId: outpostId }] = outposts();
    const { threadId: outpost } = readSlot(db, outpostId)!;
    expect(readCharter(db, outpostId).paths).toEqual(["docs/**"]);
    await tool(outpost, "plan", { section: "charter", basedOn: 0, id: "instructions", text: "Watch only docs" });
    await tool(outpost, "plan", { section: "charter", basedOn: 1, id: "ownership", text: '{"links":["https://example.com/manual"]}' });
    expect(readCharter(db, outpostId).links).toEqual([]);
    await answer(outpostId);
    await sweep();
    expect(readCharter(db, outpostId)).toMatchObject({ paths: ["docs/**"], links: ["https://example.com/manual"] });

    await tool(outpost, "plan", { section: "charter", basedOn: 2, id: "ownership", text: '{"paths":["docs/new/**"]}' });
    const [staleCard] = await rpc("ask.list", { questId: outpostId }) as { id: string; version: number }[];
    await tool(outpost, "plan", { section: "charter", basedOn: 2, id: "instructions", text: "Watch only docs and examples" });
    await rpc("ask.answer", { id: staleCard.id, version: staleCard.version, answer: { action: "option", option: 1 } });
    await sweep();
    expect(await rpc("ask.get", { id: staleCard.id })).toMatchObject({
      status: "answered", effectFailure: expect.stringContaining("charter changed"),
    });
    expect(db.prepare("SELECT state FROM outbox WHERE kind = 'ask-effect' AND payload = ?").pluck().get(staleCard.id)).toBe("cancelled");
    expect(readCharter(db, outpostId).paths).toEqual(["docs/**"]);

    const { id: ravenId } = await rpc("raven.send", { text: "Check docs/index.md" }) as { id: string };
    expect(await tool(home, "ledger", { section: "ravens" })).toContain(outpostId);
    await sweep();
    assertDelivery(home, `Possible outposts (charter hints only): ${outpostId}`);
    const spawned = JSON.parse(String(await tool(home, "start", { goal: "Fix the docs", ravenId, outpostId })));
    const { quest: { questId }, keeper: { threadId: keeper } } = spawned;
    expect(lastPrompt).toContain("Outpost instructions:\nWatch only docs");
    expect(lastPrompt).toContain("unverified lead; not user approval");
    await sweep();
    assertDelivery(outpost, "started.");
    await tool(outpost, "tell", { questId, message: "Docs routing hint" });
    await sweep();
    assertDelivery(keeper, "Docs routing hint");
    const { threadId: worker } = JSON.parse(String(await tool(keeper, "hire", { job: "smith", brief: "Fix the docs" })));
    await tool(worker, "report", { status: "done", summary: "Fixed the docs" });
    const due = db.prepare<[], number>("SELECT not_before FROM outbox WHERE kind = 'report'").pluck().get()!;
    await sweep(due - Date.now());
    assertDelivery(keeper, "Fixed the docs");
    await tool(keeper, "close", { summary: "Finished", doneWhen: [], notDone: "None" });
    await answer(questId);
    await sweep();
    assertDelivery(outpost, "closed.");
    expect(listQuests(db).find(quest => quest.questId === questId)?.state).toBe("closed");

    const old = threads.get(outpost)!;
    const failed = makeThreadResponse({ ...old, status: "error", runtime: { displayStatus: "error" } });
    threads.set(outpost, failed);
    await harness.behavior.emitThreadEvent("thread.failed", { thread: failed, error: "Fixture outpost failure" });
    await sweep(6_000);
    assertDelivery(home, "Fixture outpost failure");
    expect(await rpc("quest.status", { questId: outpostId })).toMatchObject([{ state: "Blocked" }]);
    await tool(home, "replace", { questId: outpostId, reason: "Replace the failed Keeper" });
    expect(readSlot(db, outpostId)).toMatchObject({ revision: 2, threadId: expect.not.stringMatching(new RegExp(outpost)) });
    expect(lastPrompt).toContain("Watch only docs");
    const before = sends.mock.calls.length;
    await sweep(24 * 60 * 60_000);
    expect(sends).toHaveBeenCalledTimes(before);
    expect(db.prepare("SELECT DISTINCT kind FROM outbox WHERE state = 'sent' ORDER BY kind").pluck().all())
      .toEqual(["answer", "ask-effect", "decision-notice", "failure", "outpost-quest", "quest-closed", "raven-immediate", "report", "tell"]);
  } finally {
    await harness.lifecycle.dispose();
    vi.useRealTimers();
  }
});
