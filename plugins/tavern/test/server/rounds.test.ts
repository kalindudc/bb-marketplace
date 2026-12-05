import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { defaultSettings } from "../../src/core/settings.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { observeWorkerTurns } from "../../src/server/worker-events.ts";
import { observeFailures } from "../../src/server/events.ts";
import { createWakes, scheduleRound } from "../../src/server/wakes.ts";
import { openDatabase } from "../../src/store/db.ts";
import { readHistory } from "../../src/store/history.ts";
import { enqueueWake } from "../../src/store/outbox.ts";
import { deferRoundForTell } from "../../src/store/wakes.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker, releaseWorker } from "../../src/store/workers.ts";

it("runs one standing round per interval for 24 hours without an all-idle wake", async () => {
  const { bb, harness } = createFakePluginHost();
  const db = openDatabase(bb.storage);
  let now = 100;
  const minute = 60_000;
  const cfg = defaultSettings();
  const { questId } = createQuest(db, { kind: "outpost", title: "Watch", mandate: "Watch",
    keeper: { name: "Ash", threadId: "thr_keeper" } }, now);
  const worker = makeThreadResponse({ id: "thr_worker" });
  insertWorker(db, { questId, threadId: worker.id, job: "wanderer", name: "Birch", family: "fixture", brief: "Watch", roundIntervalMs: 60 * minute });
  const send = vi.fn<Parameters<typeof sweepOutbox>[1]>().mockResolvedValue({ ok: true, delivery: "sent", messageSequence: 1 });
  const ready = async () => true;
  const wakes = createWakes(db, () => cfg, ready, () => now);
  observeWorkerTurns(bb, db, () => now);
  const settleFailures = observeFailures(bb, db, () => now);
  try {
    expect(() => scheduleRound(db, questId, worker.id, "thr_keeper", 1, cfg, now)).toThrow(/Shortest tick/);
    scheduleRound(db, questId, worker.id, "thr_keeper", 60, cfg, now);
    for (let i = 0; i < 24; i++) {
      now += 60 * minute;
      await wakes.sweep();
      await sweepOutbox(db, send, TAVERN, () => now, undefined, undefined, undefined, undefined, undefined, ready);
      await harness.behavior.emitThreadEvent("thread.active", { thread: worker });
      await harness.behavior.emitThreadEvent("thread.idle", { thread: worker, lastAssistantText: null });
    }
    expect(send).toHaveBeenCalledTimes(24);
    expect(send.mock.calls.every(([entry]) => entry.threadId === worker.id)).toBe(true);
    expect(readHistory(db, questId, 100).filter(row => row.kind === "worker-round-done")).toHaveLength(24);
    expect(db.prepare("SELECT count(*) FROM outbox WHERE kind = 'all-idle'").pluck().get()).toBe(0);
    now += 60 * minute;
    await wakes.sweep();
    expect(db.prepare("SELECT count(*) FROM outbox WHERE state = 'pending' AND kind = 'wake'").pluck().get()).toBe(1);
    deferRoundForTell(db, worker.id, now);
    enqueueWake(db, { id: "fixture-tell", questId, kind: "tell", threadId: worker.id, event: "Check now" }, now);
    now += 3 * 60 * minute;
    await wakes.sweep();
    expect(db.prepare("SELECT count(*) FROM outbox WHERE state = 'pending' AND kind = 'wake'").pluck().get()).toBe(0);
    await sweepOutbox(db, send, TAVERN, () => now, undefined, undefined, undefined, undefined, undefined, ready);
    expect(db.prepare("SELECT next_at FROM wakes").pluck().get()).toBe(now + 60 * minute);
    now += 60 * minute;
    await wakes.sweep();
    await sweepOutbox(db, send, TAVERN, () => now, undefined, undefined, undefined, undefined, undefined, ready);
    expect(send).toHaveBeenCalledTimes(26);
    const failed = makeThreadResponse({ ...worker, status: "error", runtime: { displayStatus: "error" } });
    harness.sdk.stub("threads.get", async () => failed);
    harness.sdk.stub("threads.queuedMessages.list", async () => []);
    await harness.behavior.emitThreadEvent("thread.failed", { thread: failed, error: "No retry" });
    now += 6_000;
    await settleFailures();
    await settleFailures();
    expect(db.prepare("SELECT count(*) FROM outbox WHERE kind = 'failure'").pluck().get()).toBe(1);
    expect(db.prepare("SELECT state FROM wakes").pluck().get()).toBe("cancelled");
    releaseWorker(db, questId, worker.id, now);
    await wakes.sweep();
    expect(db.prepare("SELECT state FROM wakes").pluck().get()).toBe("cancelled");
  } finally {
    await harness.lifecycle.dispose();
  }
});
