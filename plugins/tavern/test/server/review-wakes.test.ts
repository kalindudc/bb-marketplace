import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { observeWorkerTurns, sweepLongWorkers } from "../../src/server/worker-events.ts";
import { openDatabase } from "../../src/store/db.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker } from "../../src/store/workers.ts";

const hour = 60 * 60 * 1_000;
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });

it("recovers a lost worker idle event via the long sweep", async () => {
  // First plugin instance sees the worker start.
  const first = createFakePluginHost();
  const db = openDatabase(first.bb.storage);
  let now = 1;
  const { questId } = createQuest(db, { kind: "quest", title: "T", shortName: "t", mandate: "T", keeper: { name: "Wren", threadId: "thr_keeper" } }, now);
  insertWorker(db, { questId, threadId: "thr_a", name: "a", family: "unknown", job: "ranger", brief: "Read" });
  observeWorkerTurns(first.bb, db, () => now);
  await first.harness.behavior.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: "thr_a" }) });
  // The idle event arrives while the plugin is reloading, so no handler sees it.
  first.harness.sdk.stub("threads.get", async ({ threadId }) => makeThreadResponse({ id: threadId, status: "idle", runtime: { displayStatus: "idle" } }));
  now += hour;
  await sweepLongWorkers(first.bb, db, hour, now);
  expect(db.prepare("SELECT running_since, quiet_at FROM worker_activity").get()).toEqual({ running_since: null, quiet_at: now });
  expect(db.prepare("SELECT kind FROM outbox").pluck().all()).toEqual(["all-idle"]);
  dispose = () => first.harness.lifecycle.dispose();
});

it("stops an orphaned Tavern hire but allows the user's later messages", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  dispose = () => harness.lifecycle.dispose();
  createQuest(db, { kind: "quest", title: "T", shortName: "t", mandate: "T", keeper: { name: "Wren", threadId: "thr_keeper" } }, 0);
  const orphan = makeThreadResponse({ id: "thr_orphan", parentThreadId: "thr_keeper", providerId: "pi", originPluginId: TAVERN.pluginId });
  harness.sdk.stub("threads.get", async ({ threadId }) => threadId === "thr_orphan" ? orphan : makeThreadResponse({ id: threadId }));
  const stop = vi.fn(async () => ({ ok: true }) as never);
  harness.sdk.stub("threads.stop", stop);
  const dispatch = (typed: boolean) => harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
    thread: orphan, attempt: "start-turn", requestedExecution: { providerId: "pi" }, initiator: "user", senderThreadId: null,
    ...(typed ? { origin: null, originPluginId: null, input: { text: "New work" } } : { originPluginId: TAVERN.pluginId }),
  }));
  expect(await dispatch(false)).toMatchObject({ action: "reject", message: expect.stringContaining("Hire it again") });
  expect(stop).toHaveBeenCalledExactlyOnceWith({ threadId: orphan.id });
  expect(await dispatch(true)).toEqual({ action: "proceed" });
  expect(db.prepare("SELECT COUNT(*) FROM workers").pluck().get()).toBe(0);
});
