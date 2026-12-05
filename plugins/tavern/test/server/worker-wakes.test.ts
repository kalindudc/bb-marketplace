import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { QuestId } from "../../src/core/ids.ts";
import { observeWorkerTurns, recoverWorkerIdle, sweepLongWorkers } from "../../src/server/worker-events.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { openDatabase } from "../../src/store/db.ts";
import { enqueueWake } from "../../src/store/outbox.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker, markWorkerReported } from "../../src/store/workers.ts";

const hour = 60 * 60 * 1_000;
let host: ReturnType<typeof createFakePluginHost>;
let db: ReturnType<typeof openDatabase>;
let questId: QuestId;
let now: number;
const a = makeThreadResponse({ id: "thr_a" });
const b = makeThreadResponse({ id: "thr_b" });

beforeEach(() => {
  host = createFakePluginHost();
  db = openDatabase(host.bb.storage);
  now = 1;
  questId = createQuest(db, { kind: "quest", title: "Test", shortName: "test", mandate: "Test",
    keeper: { name: "Wren", threadId: "thr_keeper" } }, now).questId;
  for (const { id } of [a, b]) {
    insertWorker(db, { questId, threadId: id, name: id, family: "unknown", job: "ranger", brief: "Read" });
  }
  host.harness.sdk.stub("threads.get", async ({ threadId }) => makeThreadResponse({
    id: threadId, status: "active", runtime: { displayStatus: "active" },
  }));
  observeWorkerTurns(host.bb, db, () => now);
});
afterEach(async () => { await host.harness.lifecycle.dispose(); });

const sweepLong = () => sweepLongWorkers(host.bb, db, hour, now);
const kinds = () => db.prepare("SELECT kind FROM outbox ORDER BY rowid").pluck().all();

it("recovers idle turns younger than the long threshold on startup and does so once", async () => {
  await active(a);
  now += 10;
  host.harness.sdk.stub("threads.get", async () => makeThreadResponse({
    id: a.id, status: "idle", runtime: { displayStatus: "idle" },
  }));
  await recoverWorkerIdle(host.bb, db, now);
  await recoverWorkerIdle(host.bb, db, now);
  expect(kinds()).toEqual(["all-idle"]);
});

it("marks only an unreported turn quiet and does not wake if a delivery is due", async () => {
  await active(a);
  markWorkerReported(db, a.id);
  await idle(a);
  expect(db.prepare("SELECT quiet_at FROM worker_activity WHERE thread_id = ?").pluck().get(a.id)).toBeNull();
  await active(b);
  enqueueWake(db, { id: "due", questId, kind: "answer", event: "An answer is waiting" }, now);
  await idle(b);
  expect(db.prepare("SELECT quiet_at FROM worker_activity WHERE thread_id = ?").pluck().get(b.id)).toBe(now);
  expect(kinds()).toEqual(["answer"]);
});

it("wakes on all-idle without waiting for a future timed default", async () => {
  await active(a);
  enqueueWake(db, { id: "future", questId, kind: "ask-default", event: "ask id", notBefore: now + hour }, now);
  await idle(a);
  expect(kinds()).toEqual(["ask-default", "all-idle"]);
});
const active = (thread: typeof a) => host.harness.behavior.emitThreadEvent("thread.active", { thread });
const idle = (thread: typeof a) => host.harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "Result" });

it("carries quiet on the next folded report, without a second Keeper wake", async () => {
  await active(a);
  await active(b);
  await idle(a);
  expect(kinds()).toEqual([]);
  markWorkerReported(db, b.id);
  enqueueWake(db, { id: "report1", questId, kind: "report", foldMs: 120_000, event: "First report" }, now);
  now += 10;
  enqueueWake(db, { id: "report2", questId, kind: "report", foldMs: 120_000, event: "Second report" }, now);
  await idle(b);
  expect(kinds()).toEqual(["report", "report"]);
  now += 120_000;
  const messages: string[] = [];
  await sweepOutbox(db, async ({ input }) => { messages.push(JSON.stringify(input)); return {} as never; }, TAVERN, () => now);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("First report");
  expect(messages[0]).toContain("Second report");
  expect(messages[0]).toContain(a.id);
  expect(db.prepare("SELECT quiet_at FROM worker_activity WHERE thread_id = ?").pluck().get(a.id)).toBeNull();
});

it("wakes once when all workers go quiet, and an uneventful day queues nothing else", async () => {
  await active(a);
  await active(b);
  await idle(a);
  expect(kinds()).toEqual([]);
  await idle(b);
  await idle(b);
  expect(kinds()).toEqual(["all-idle"]);
  now += 24 * hour;
  await sweepLong();
  expect(kinds()).toEqual(["all-idle"]);
});

it("wakes once per actual running turn after the threshold", async () => {
  now += 24 * hour;
  await sweepLong();
  expect(kinds()).toEqual([]);
  await active(a);
  now += hour - 1;
  await sweepLong();
  expect(kinds()).toEqual([]);
  now += 1;
  await sweepLong();
  now += hour;
  await sweepLong();
  expect(kinds()).toEqual(["running-long"]);
});

it("records a quiet turn when the long sweep finds an idle thread", async () => {
  await active(a);
  host.harness.sdk.stub("threads.get", async () => makeThreadResponse({
    id: a.id, status: "idle", runtime: { displayStatus: "idle" },
  }));
  now += hour;
  await sweepLong();
  expect(kinds()).toEqual(["all-idle"]);
  expect(db.prepare("SELECT running_since FROM worker_activity WHERE thread_id = ?").pluck().get(a.id)).toBeNull();
});
