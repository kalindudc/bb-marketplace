import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { createWakes, threadReadyForTick } from "../../src/server/wakes.ts";
import { enqueueWake, readDelivery } from "../../src/store/outbox.ts";
import { readQuestHold, setQuestHold } from "../../src/store/pause.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker } from "../../src/store/workers.ts";

function fixture() {
  const keeper = "thr_keeper", worker = "thr_worker";
  const statuses = new Map<string, "active" | "idle">([[keeper, "active"], [worker, "idle"]]);
  const queued: ReturnType<typeof makeQueueEntry>[] = [];
  const thread = (id: string) => {
    const status = statuses.get(id) ?? "idle";
    return makeThreadResponse({ id, status, runtime: { displayStatus: status } });
  };
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, sdk: { threads: {
    get: async ({ threadId }) => thread(threadId),
    queuedMessages: { list: async ({ threadId }) => queued.filter(row => row.threadId === threadId) },
  } } });
  const db = registerTavern(bb, TAVERN);
  const { questId } = createQuest(db, { kind: "quest", title: "Fixture", mandate: "Prove silent delivery",
    keeper: { name: "Lark", threadId: keeper } }, 0);
  insertWorker(db, { threadId: worker, questId, name: "Fern", family: "fixture", job: "ranger", brief: "Check the fixtures" });
  const dispatch = (id: string, text: string, originPluginId: string | null) =>
    harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread: thread(id), input: { text, blocks: [{ type: "text", text, mentions: [] }] }, originPluginId,
      origin: originPluginId ? "plugin" : "app", initiator: "user", senderThreadId: null,
    }));
  const deliveries: { id: string; target: "start" | "steer" }[] = [];
  const send = vi.fn<BbPluginApi["sdk"]["threads"]["send"]>(async ({ threadId, input, mode }) => {
    expect(input.every(block => block.visibility === "agent-only")).toBe(true);
    const text = input.flatMap(block => block.type === "text" ? [block.text] : []).join("\n\n");
    const outcome = await dispatch(threadId, text, TAVERN.pluginId);
    if (outcome.action === "wait" || mode === "queue-if-active" && statuses.get(threadId) === "active") {
      const entry = makeQueueEntry({ threadId, content: input, originPluginId: TAVERN.pluginId });
      queued.push(entry);
      return { ok: true, delivery: "queued", queuedMessage: entry };
    }
    expect(outcome.action).toBe("proceed");
    deliveries.push({ id: threadId, target: statuses.get(threadId) === "active" && mode === "steer-if-active" ? "steer" : "start" });
    statuses.set(threadId, "active");
    return { ok: true, delivery: "sent", messageSequence: deliveries.length };
  });
  return { db, bb, harness, questId, keeper, worker, dispatch, queued, statuses, deliveries, send };
}

it("steers without acquiring typed provenance; an intervening pause holds even an admitted plugin send", async () => {
  const f = fixture();
  try {
    const sentByUser = () => f.db.prepare("SELECT text FROM typed_messages ORDER BY rowid").pluck().all();
    const entry = (id: string, event: string) => enqueueWake(f.db, { id, event, questId: f.questId, kind: "decision-notice" }, 1);
    const sweep = (send = f.send) => sweepOutbox(f.db, send, TAVERN, () => 2);
    entry("first", "A fixture decision was applied.");
    await sweep();
    expect(f.deliveries).toEqual([{ id: f.keeper, target: "steer" }]);
    expect(sentByUser()).toEqual([]);
    await f.dispatch(f.keeper, "Check the fixture.", null);
    expect(sentByUser()).toEqual(["Check the fixture."]);
    entry("paused", "Resume quest");
    await sweep(vi.fn(async params => {
      setQuestHold(f.db, f.questId, true);
      return f.send(params);
    }));
    expect(f.queued).toMatchObject([{ originPluginId: TAVERN.pluginId, content: [{ visibility: "agent-only" }] }]);
    expect(readQuestHold(f.db, f.questId)).toBeDefined();
    expect(sentByUser()).toEqual(["Check the fixture."]);
    entry("held", "Do not send until resumed.");
    await sweep();
    expect(readDelivery(f.db, "held")?.state).toBe("pending");
  } finally { await f.harness.lifecycle.dispose(); }
});

it("holds a due tick while a tell steers into its running turn, then starts the tick from idle", async () => {
  const f = fixture();
  try {
    let now = 0;
    const ready = threadReadyForTick(f.bb);
    const wakes = createWakes(f.db, defaultSettings, ready, () => now);
    wakes.schedule(f.worker, { everyMinutes: 15, until: new Date(90 * 60_000).toISOString(), note: "Check again" });
    now += 15 * 60_000;
    await wakes.sweep();
    const tick = f.db.prepare<[], string>("SELECT delivery_id FROM wakes").pluck().get()!;
    expect(readDelivery(f.db, tick)?.state).toBe("pending");
    f.statuses.set(f.worker, "active");
    enqueueWake(f.db, { id: "tell", questId: f.questId, threadId: f.worker, kind: "tell", event: "Check this while you work." }, now);
    const sweep = () => sweepOutbox(f.db, f.send, TAVERN, () => now, undefined, undefined,
      undefined, undefined, undefined, ready);
    await sweep();
    expect(f.deliveries).toEqual([{ id: f.worker, target: "steer" }]);
    expect(f.send.mock.calls[0][0].input).toHaveLength(1);
    expect(readDelivery(f.db, tick)?.state).toBe("pending");
    expect(await ready(f.worker)).toBe(false);
    f.statuses.set(f.worker, "idle");
    await sweep();
    expect(f.deliveries.at(-1)).toEqual({ id: f.worker, target: "start" });
    expect(readDelivery(f.db, tick)?.state).toBe("sent");
  } finally { await f.harness.lifecycle.dispose(); }
});
