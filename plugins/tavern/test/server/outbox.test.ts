import { createFakePluginHost, makeQueueEntry } from "@get-bb/plugin-sdk/testing";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TAVERN } from "../../src/plugin-id.ts";
import { runOutbox, sweepOutbox } from "../../src/server/outbox.ts";
import { createAsks } from "../../src/server/asks.ts";
import { openDatabase } from "../../src/store/db.ts";
import { readHistory } from "../../src/store/history.ts";
import { enqueueWake, readDelivery } from "../../src/store/outbox.ts";
import { setGlobalPause, setQuestHold } from "../../src/store/pause.ts";
import { createQuest } from "../../src/store/quests.ts";
import { replaceKeeper } from "../../src/store/slots.ts";

let host: ReturnType<typeof createFakePluginHost>;
let db: ReturnType<typeof openDatabase>;
let quest: ReturnType<typeof makeQuest>;
let now: number;
const send = vi.fn<BbPluginApi["sdk"]["threads"]["send"]>();
const accepted = { ok: true, delivery: "sent", messageSequence: 1 } as const;
const makeQuest = (threadId: string) => createQuest(db, {
  kind: "quest", shortName: "sample", title: "Sample quest", mandate: "Check delivery", keeper: { name: "Wren", threadId },
}, now);
const enqueue = (id: string, input: Partial<Parameters<typeof enqueueWake>[1]> = {}) => enqueueWake(db, {
  id, questId: quest.questId, kind: "grant", event: id, ...input,
}, now);
const sweep = () => sweepOutbox(db, send, TAVERN, () => now);
const targets = () => send.mock.calls.map(([input]) => input.threadId);
const packets = () => send.mock.calls.map(([input]) => input.input![0]).map((block) => block!.type === "text" ? block!.text : "");

beforeEach(() => {
  host = createFakePluginHost();
  db = openDatabase(host.bb.storage);
  now = 1_000;
  quest = makeQuest("thr_a");
  send.mockReset().mockResolvedValue(accepted);
});
afterEach(() => host.harness.lifecycle.dispose());

it("sweeps immediately at startup, waits before the next sweep and stops on abort", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  enqueue("startup");
  const service = runOutbox(sweep, controller.signal);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(readDelivery(db, "startup")?.state).toBe("sent");
    enqueue("later");
    await vi.advanceTimersByTimeAsync(4_999);
    expect(targets()).toEqual(["thr_a"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(targets()).toEqual(["thr_a", "thr_a"]);
  } finally {
    controller.abort();
    await service;
    vi.useRealTimers();
  }
});

it("resolves slot holders at send time and only re-addresses the old holder's pending rows", async () => {
  enqueue("slot", { notBefore: now + 1 });
  enqueue("direct", { threadId: "thr_a", notBefore: now + 1 });
  enqueue("worker", { threadId: "thr_worker", notBefore: now + 1 });
  await sweep();
  expect(targets()).toEqual([]);
  replaceKeeper(db, quest.questId, 1, "thr_b", "replacement", ++now);
  await sweep();
  expect(targets()).toEqual(["thr_b", "thr_b", "thr_worker"]);
});

it("does not mark a wake sent if the Keeper changes during its SDK send", async () => {
  enqueue("in-flight");
  send.mockImplementationOnce(async () => {
    replaceKeeper(db, quest.questId, 1, "thr_b", "replacement", now);
    return accepted;
  });
  await sweep();
  expect(readDelivery(db, "in-flight")?.state).toBe("pending");
  await sweep();
  expect(targets()).toEqual(["thr_a", "thr_b"]);
  expect(readDelivery(db, "in-flight")?.state).toBe("sent");
});

it("does not send a worker wake cancelled while it reads the fallback context", async () => {
  enqueue("worker", { threadId: "thr_worker" });
  await sweepOutbox(db, send, TAVERN, () => now, undefined, undefined, undefined, undefined, async () => {
    db.prepare("UPDATE outbox SET state = 'cancelled' WHERE id = ?").run("worker");
    return "Standing from before release";
  });
  expect(send).not.toHaveBeenCalled();
  expect(readDelivery(db, "worker")?.state).toBe("cancelled");
});

it.each(["report", "raven"] as const)("folds %s within a fixed window and keeps source ids idempotent", async (kind) => {
  enqueue("one", { kind, foldKey: "matching" });
  now += 119_999;
  enqueue("two", { kind, foldKey: "matching" });
  expect(enqueue("two", { kind, foldKey: "matching" })).toBe(false);
  enqueue("elsewhere", { kind, foldKey: "matching", threadId: "thr_c" });
  await sweep();
  expect(targets()).toEqual([]);
  now++;
  enqueue("next", { kind, foldKey: "matching" });
  await sweep();
  expect(packets()).toEqual([expect.stringMatching(/^one\ntwo\n\nTavern quest/)]);
  now += 120_000;
  await sweep();
  expect(packets().map((packet) => packet.split("\n\n")[0])).toEqual(["one\ntwo", "elsewhere", "next"]);
});

it.each(["report", "forge"] as const)("retains %s text for retry, then clears the delivered copy but keeps the receipt and dedupe ID", async (kind) => {
  send.mockRejectedValueOnce(new Error("temporary"));
  enqueue("notice", { kind, event: "Check the reported result." });
  now += 120_000;
  await sweep();
  expect(readDelivery(db, "notice")).toMatchObject({ state: "pending", event: "Check the reported result." });
  now += 5_000;
  await sweep();
  expect(packets()).toEqual([expect.stringContaining("Check the reported result."), expect.stringContaining("Check the reported result.")]);
  expect(readDelivery(db, "notice")).toMatchObject({ state: "sent", event: "", attempts: 2 });
  expect(db.prepare("SELECT id FROM transcript_receipts WHERE id = 'delivery:notice'").get()).toBeDefined();
  expect(enqueue("notice", { kind })).toBe(false);
});

it("accepts a BB queue receipt as delivery and backs off on a transient error", async () => {
  send.mockRejectedValueOnce(new Error("temporary")).mockRejectedValueOnce(new Error("still temporary"))
    .mockResolvedValueOnce({ ok: true, delivery: "queued", queuedMessage: makeQueueEntry() });
  enqueue("retry");
  await sweep();
  expect(readDelivery(db, "retry")).toMatchObject({ attempts: 1, state: "pending", notBefore: now + 5_000 });
  await sweep();
  expect(send).toHaveBeenCalledTimes(1);
  now += 5_000;
  await sweep();
  expect(readDelivery(db, "retry")).toMatchObject({ attempts: 2, state: "pending", notBefore: now + 10_000 });
  now += 10_000;
  await sweep();
  await sweep();
  expect(send).toHaveBeenCalledTimes(3);
  expect(readDelivery(db, "retry")?.state).toBe("sent");
});

it("records a terminal send failure atomically and keeps delivering other rows", async () => {
  send.mockRejectedValueOnce(Object.assign(new Error("not found"), { status: 404 }));
  enqueue("invalid", { threadId: "thr_missing" });
  enqueue("valid");
  await sweep();
  await sweep();
  expect(send).toHaveBeenCalledTimes(2);
  expect(readDelivery(db, "invalid")).toMatchObject({ attempts: 1, state: "failed" });
  expect(readHistory(db, quest.questId, 10)).toMatchObject([
    { kind: "delivery-failed", detail: { id: "invalid", threadId: "thr_missing", error: "not found" } },
  ]);
});

it("reports a delivery write failure without blocking the valid item behind it", async () => {
  const warn = vi.fn();
  enqueue("broken");
  enqueue("valid");
  db.exec("CREATE TRIGGER broken BEFORE UPDATE ON outbox WHEN OLD.id = 'broken' BEGIN SELECT RAISE(ABORT, 'write failed'); END");
  await sweepOutbox(db, send, TAVERN, () => now, undefined, warn);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("delivery broken"));
  expect(readDelivery(db, "valid")?.state).toBe("sent");
});

it("keeps slot mail pending if its holder disappears, then delivers to the replacement", async () => {
  enqueue("replacement");
  send.mockRejectedValueOnce(Object.assign(new Error("not found"), { status: 404 }));
  await sweep();
  expect(readDelivery(db, "replacement")?.state).toBe("pending");
  replaceKeeper(db, quest.questId, 1, "thr_b", "replacement", now);
  now += 5_000;
  await sweep();
  expect(targets()).toEqual(["thr_a", "thr_b"]);
  expect(readDelivery(db, "replacement")?.state).toBe("sent");
});

it("holds globally, resumes in order, and leaves another quest's hold in place", async () => {
  const other = makeQuest("thr_c");
  enqueue("first");
  enqueue("other", { questId: other.questId });
  enqueue("last");
  setQuestHold(db, other.questId, true);
  setGlobalPause(db, true);
  await sweep();
  expect(packets()).toEqual([]);
  setGlobalPause(db, false);
  await sweep();
  expect(packets().map((packet) => packet.split("\n\n")[0])).toEqual(["first", "last"]);
  setQuestHold(db, other.questId, false);
  await sweep();
  expect(targets()).toEqual(["thr_a", "thr_a", "thr_c"]);
});

it("honors a hold set while another row is in flight", async () => {
  send.mockImplementationOnce(async () => {
    setGlobalPause(db, true);
    return accepted;
  });
  enqueue("first");
  enqueue("second");
  await sweep();
  expect(readDelivery(db, "first")?.state).toBe("sent");
  expect(readDelivery(db, "second")?.state).toBe("pending");
});

function seedAsk() {
  const asks = createAsks(db, () => {}, () => now);
  const ask = asks.create("thr_a", {
    question: "Keep the fixture?", why: "Your fixture.", meanwhile: "Keep working.",
    options: [{ label: "yes", detail: "Keep it." }], recommendation: 1,
  });
  return () => asks.answer(ask.id, 1, { action: "option", option: 1 });
}

it("rolls back the answer if enqueue fails", () => {
  const answer = seedAsk();
  db.exec("CREATE TRIGGER fail_enqueue BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'write failed'); END");
  expect(answer).toThrow("write failed");
  expect(db.prepare("SELECT answer FROM asks").get()).toEqual({ answer: null });
  expect(readHistory(db, quest.questId, 10).map(({ kind }) => kind)).toEqual(["ask-opened"]);
});

it("after a crash between acceptance and marking, duplicates only the message, not the answer", async () => {
  const answer = seedAsk();
  answer();
  db.exec("CREATE TRIGGER crash BEFORE UPDATE ON outbox BEGIN SELECT RAISE(ABORT, 'crash'); END");
  await expect(sweep()).rejects.toThrow("crash");
  db.exec("DROP TRIGGER crash");
  await sweep();
  await sweep();
  expect(packets()).toEqual([packets()[0], packets()[0]]);
  expect(packets()[0]).toMatch(/^Answer to “Keep the fixture\?”: yes[\s\S]*\n\nTavern quest/);
  expect(answer).toThrow(/Already answered/);
  expect(readHistory(db, quest.questId, 10).filter(({ kind }) => kind === "ask-answered")).toHaveLength(1);
});
