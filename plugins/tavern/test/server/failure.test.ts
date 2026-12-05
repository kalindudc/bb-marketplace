import { createFakePluginHost, makeQueueEntry, makeThreadResponse, makeTurnFailedEvent } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultSettings } from "../../src/core/settings.ts";
import { createWakes } from "../../src/server/wakes.ts";
import { listWakes } from "../../src/store/wakes.ts";
import { observeFailures } from "../../src/server/events.ts";
import { openDatabase } from "../../src/store/db.ts";
import { readHistory } from "../../src/store/history.ts";
import { dueDeliveries } from "../../src/store/outbox.ts";
import { createQuest } from "../../src/store/quests.ts";

const worker = "thr_worker";
let host: ReturnType<typeof createFakePluginHost>;
let db: ReturnType<typeof openDatabase>;
let questId: ReturnType<typeof createQuest>["questId"];
let reconcile: ReturnType<typeof observeFailures>;
let now: number;
const errorThread = makeThreadResponse({ id: worker, status: "error", runtime: { displayStatus: "error" }, updatedAt: 10 });
const failure = makeTurnFailedEvent({ threadId: worker, requestId: "request-1" });
const get = vi.fn();
const queue = vi.fn();

beforeEach(() => {
  now = 1_000;
  get.mockReset().mockResolvedValue(errorThread);
  queue.mockReset().mockResolvedValue([]);
  host = createFakePluginHost({ sdk: { threads: { get, queuedMessages: { list: queue } } } });
  db = openDatabase(host.bb.storage);
  ({ questId } = createQuest(db, {
    kind: "quest", shortName: "test", title: "Test", mandate: "Check", keeper: { name: "Wren", threadId: "thr_keeper" },
  }, now));
  db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES (?, ?, 'smith', 'Leaf', 'test', 'working')")
    .run(worker, questId);
  reconcile = observeFailures(host.bb, db, () => now);
});
afterEach(() => host.harness.lifecycle.dispose());

it.each([false, true])("records both host events as one final failure regardless of order (turn first: %s)", async (turnFirst) => {
  const emit = host.harness.behavior.emitThreadEvent;
  const threadFailed = () => emit("thread.failed", { thread: errorThread, error: "fixture error" });
  const turnFailed = () => emit("turn.failed", failure);
  if (turnFirst) { await turnFailed(); await threadFailed(); }
  else { await threadFailed(); await turnFailed(); }
  await reconcile();
  expect(readHistory(db, questId, 10)).toEqual([]);
  now += 5_000;
  await reconcile();
  await threadFailed();
  await turnFailed();
  await reconcile();
  expect(readHistory(db, questId, 10)).toMatchObject([
    { kind: "thread-failed", detail: { threadId: worker, requestId: "request-1", error: "fixture error" } },
  ]);
  expect(dueDeliveries(db, now)).toHaveLength(1);
});

it("cancels worker wakes only when its failure is final", async () => {
  const wakes = createWakes(db, defaultSettings, async () => true, () => now);
  wakes.schedule(worker, { inMinutes: 1 });
  await host.harness.behavior.emitThreadEvent("turn.failed", failure);
  await reconcile();
  expect(listWakes(db, { questId }, 0, 20).items).toHaveLength(1);
  now += 5_000;
  await reconcile();
  expect(listWakes(db, { questId }, 0, 20).items).toEqual([]);
  expect(readHistory(db, questId, 10).filter(({ kind }) => kind === "wakes-cancelled")).toHaveLength(1);
});

it("does not report a pending retry or a failed turn that succeeds on retry", async () => {
  await host.harness.behavior.emitThreadEvent("turn.failed", failure);
  queue.mockResolvedValue([makeQueueEntry({
    threadId: worker, payload: { kind: "retry", retryOfTurnRequestId: "request-1", reason: "retry", attempt: 2 },
  })]);
  now += 5_000;
  await reconcile();
  expect(readHistory(db, questId, 10)).toEqual([]);
  queue.mockResolvedValue([]);
  get.mockResolvedValue(makeThreadResponse({ id: worker, status: "active" }));
  await reconcile();
  expect(readHistory(db, questId, 10)).toEqual([]);
  get.mockResolvedValue(makeThreadResponse({ id: worker, status: "idle" }));
  await reconcile();
  expect(readHistory(db, questId, 10)).toEqual([]);
  expect(dueDeliveries(db, now)).toEqual([]);
});

it("does not finalize a candidate replaced while checking the host", async () => {
  const emit = host.harness.behavior.emitThreadEvent;
  await emit("turn.failed", failure);
  now += 5_000;
  get.mockImplementationOnce(async () => {
    await emit("thread.idle", { thread: makeThreadResponse({ id: worker, status: "idle" }), lastAssistantText: null });
    await emit("turn.failed", { ...failure, requestId: "request-2" });
    return errorThread;
  });
  await reconcile();
  expect(readHistory(db, questId, 10)).toEqual([]);
  now += 5_000;
  await reconcile();
  expect(readHistory(db, questId, 10)).toMatchObject([{ detail: { requestId: "request-2" } }]);
});

it("ignores unrelated threads, and forwards current Keeper failures to the home slot", async () => {
  const emit = host.harness.behavior.emitThreadEvent;
  await emit("turn.failed", { ...failure, threadId: "thr_unowned" });
  now += 5_000;
  await reconcile();
  expect(get).not.toHaveBeenCalled();
  const home = createQuest(db, {
    kind: "home", shortName: "home", title: "Home", mandate: "Lead", keeper: { name: "Oak", threadId: "thr_home" },
  }, now);
  get.mockResolvedValue({ ...errorThread, id: "thr_keeper" });
  await emit("turn.failed", { ...failure, threadId: "thr_keeper" });
  now += 5_000;
  await reconcile();
  expect(readHistory(db, questId, 10)).toMatchObject([{ detail: { threadId: "thr_keeper" } }]);
  expect(db.prepare("SELECT quest_id AS questId FROM outbox").all()).toEqual([{ questId: home.questId }]);
});
