import { registerTavern } from "../../server.ts";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { QuestId } from "../../src/core/ids.ts";
import { readLedger, readWorkerLedger } from "../../src/store/ledger.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createWakes } from "../../src/server/wakes.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { openDatabase } from "../../src/store/db.ts";
import { appendHistory, readHistory } from "../../src/store/history.ts";
import { setGlobalPause, setQuestHold } from "../../src/store/pause.ts";
import { createQuest } from "../../src/store/quests.ts";
import { replaceKeeper } from "../../src/store/slots.ts";
import { insertWorker, releaseWorker } from "../../src/store/workers.ts";
import { cancelWakes, recordWakeFact } from "../../src/store/wakes.ts";

let host: ReturnType<typeof createFakePluginHost>;
let db: ReturnType<typeof openDatabase>;
let wakes: ReturnType<typeof createWakes>;
let questId: QuestId;
let now: number;
let settings: ReturnType<typeof defaultSettings>;
const at = () => now;
const ready = vi.fn(async (_threadId: string) => true);
const send = vi.fn<Parameters<typeof sweepOutbox>[1]>();
const min = 60_000;
const iso = (minutes: number) => new Date(now + minutes * min).toISOString();
const deliveryCount = () => db.prepare<[], number>("SELECT count(*) FROM outbox WHERE kind = 'wake'").pluck().get();
const sweep = async () => {
  await wakes.sweep();
  await sweepOutbox(db, send, TAVERN, at, undefined, undefined, undefined, undefined, undefined, ready);
};
const schedule = (threadId: string, minutes: number) => wakes.schedule(threadId, { inMinutes: minutes, note: "Continue" });

beforeEach(() => {
  host = createFakePluginHost();
  db = openDatabase(host.bb.storage);
  now = Date.UTC(2026, 0, 1);
  settings = { ...defaultSettings(), shortestTickMinutes: 1 };
  ready.mockReset().mockResolvedValue(true);
  send.mockReset().mockResolvedValue({ ok: true, delivery: "sent", messageSequence: 1 });
  questId = createQuest(db, { kind: "quest", shortName: "fixture", title: "Fixture", mandate: "Test wakes",
    keeper: { threadId: "thr_keeper", name: "Wren" } }, now).questId;
  insertWorker(db, { threadId: "thr_worker", questId, job: "ranger", name: "Ash", family: "fixture", brief: "Check the trail" });
  wakes = createWakes(db, () => settings, ready, at);
});
afterEach(() => host.harness.lifecycle.dispose());

it("persists a scheduled wake and a queued delivery across separate scheduler instances", async () => {
  const { id } = schedule("thr_keeper", 1);
  now += min;
  const restart = async () => {
    const previous = db;
    host = await host.harness.lifecycle.reload(() => {});
    db = openDatabase(host.bb.storage);
    expect(db).not.toBe(previous);
    wakes = createWakes(db, () => settings, ready, at);
  };
  await restart();
  await wakes.sweep();
  expect(deliveryCount()).toBe(1);
  await restart();
  await sweep();
  await sweep();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject({ threadId: "thr_keeper", input: [{ text: expect.stringContaining("approves nothing") }] });
  expect(wakes.list("thr_keeper").items).toEqual([]);
  expect(readHistory(db, questId, 10)).toContainEqual(expect.objectContaining({ kind: "wake-fired", detail: expect.objectContaining({ id }) }));
});

it("holds both pauses and coalesces a tick without spending counts on missed intervals", async () => {
  wakes.schedule("thr_keeper", { everyMinutes: 1, count: 3, until: iso(12) });
  schedule("thr_keeper", 2);
  setGlobalPause(db, true);
  setQuestHold(db, questId, true);
  now += 5 * min;
  await sweep();
  setGlobalPause(db, false);
  await sweep();
  expect(send).not.toHaveBeenCalled();
  setQuestHold(db, questId, false);
  await sweep();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].input).toHaveLength(2);
  await sweep();
  expect(send).toHaveBeenCalledTimes(1);
  expect(wakes.list("thr_keeper").items).toMatchObject([{ remaining: 2, nextAt: now + min }]);
  now += min;
  await sweep();
  now += min;
  await sweep();
  now += min;
  await sweep();
  expect(send).toHaveBeenCalledTimes(3);
  expect(wakes.list("thr_keeper").items).toEqual([]);
});

it("does not add ticks while busy, while a prior delivery is unsent, or after the deadline", async () => {
  wakes.schedule("thr_worker", { everyMinutes: 1, until: iso(6) });
  ready.mockResolvedValue(false);
  now += min;
  await sweep();
  expect(deliveryCount()).toBe(0);
  ready.mockResolvedValue(true);
  now += min;
  await wakes.sweep();
  now += min;
  await wakes.sweep();
  expect(deliveryCount()).toBe(1);
  await sweep();
  ready.mockResolvedValue(false);
  now += min;
  await sweep();
  expect(deliveryCount()).toBe(1);
  now += 3 * min;
  await sweep();
  expect(wakes.list("thr_worker").items).toEqual([]);
  expect(send).toHaveBeenCalledTimes(1);
});

it("rechecks the tick deadline after asynchronous delivery preparation", async () => {
  wakes.schedule("thr_worker", { everyMinutes: 1, until: iso(1) });
  now += min;
  await wakes.sweep();
  expect(deliveryCount()).toBe(1);
  ready.mockImplementationOnce(async () => { now++; return true; });
  await sweep();
  expect(send).not.toHaveBeenCalled();
  await sweep();
  expect(wakes.list("thr_worker").items).toEqual([]);
});

it("routes a queued wake to the replacement and fences the old Keeper", async () => {
  schedule("thr_keeper", 1);
  now += min;
  await wakes.sweep();
  replaceKeeper(db, questId, 1, "thr_next", "Handoff", now);
  expect(() => wakes.list("thr_keeper")).toThrow(/current/);
  expect(wakes.list("thr_next").items).toHaveLength(1);
  await sweep();
  expect(send.mock.calls[0][0].threadId).toBe("thr_next");
});

it("allows a home Keeper to schedule and list its own wakes", () => {
  createQuest(db, { kind: "home", shortName: "home", title: "Home", mandate: "Route goals",
    keeper: { threadId: "thr_home", name: "River" } }, now);
  const { id } = schedule("thr_home", 2);
  expect(wakes.list("thr_home").items).toMatchObject([{ id, ownerThreadId: null }]);
});

it("enforces member and quest caps and does not let a Keeper cancel a worker's wake", () => {
  settings.wakesPerMember = 1;
  settings.wakesPerQuest = 2;
  const { id } = schedule("thr_keeper", 1);
  expect(() => schedule("thr_keeper", 1)).toThrow(/Wakes per member/);
  const worker = schedule("thr_worker", 1);
  expect(wakes.list("thr_worker").items).toMatchObject([{ id: worker.id }]);
  expect(wakes.list("thr_keeper").items).toMatchObject([{ id }]);
  expect(readLedger(db, questId, "wakes").items).toHaveLength(2);
  expect(readWorkerLedger(db, "thr_worker", questId, "wakes", 0).items).toMatchObject([{ id: worker.id }]);
  expect(readWorkerLedger(db, "thr_worker", questId, "charter", 0)).toMatchObject({ charter: null, note: expect.stringMatching(/not an outpost/) });
  expect(readLedger(db, questId, "charter")).toMatchObject({ section: "charter", charter: null, items: [] });
  expect(() => wakes.cancel("thr_keeper", worker.id)).toThrow(/own/);
  expect(() => wakes.cancel("thr_worker", id)).toThrow(/own/);
  expect(() => schedule("thr_outside", 1)).toThrow(/current/);
  settings.wakesPerMember++;
  expect(() => schedule("thr_worker", 1)).toThrow(/Wakes per quest/);
  wakes.cancel("thr_worker", worker.id);
  expect(schedule("thr_worker", 1)).toHaveProperty("id");
});

it("cancels already queued member wakes on release or close", async () => {
  schedule("thr_worker", 1);
  schedule("thr_keeper", 1);
  now += min;
  await wakes.sweep();
  releaseWorker(db, questId, "thr_worker", now);
  cancelWakes(db, { questId }, "quest closed", now);
  await sweep();
  expect(send).not.toHaveBeenCalled();
  expect(readHistory(db, questId, 10).filter(({ kind }) => kind === "wakes-cancelled")).toHaveLength(2);
});

it("cancels a finally failed worker's schedules but keeps slot-owned mail for a replacement", async () => {
  schedule("thr_worker", 1);
  schedule("thr_keeper", 1);
  for (const thread of ["thr_worker", "thr_keeper"]) db.prepare(
    "INSERT INTO thread_failures(thread_id, quest_id, observed_at, token, final) VALUES (?, ?, ?, 'fixture', 1)",
  ).run(thread, questId, now);
  now += min;
  await sweep();
  expect(send).not.toHaveBeenCalled();
  replaceKeeper(db, questId, 1, "thr_next", "Failure", now);
  await sweep();
  expect(send.mock.calls.map(([input]) => input.threadId)).toEqual(["thr_next"]);
});

it("routes the tool and the client list through their real authorization checks", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    const db = registerTavern(bb, TAVERN);
    const { questId } = createQuest(db, { kind: "quest", shortName: "fixture", title: "Fixture", mandate: "Test",
      keeper: { threadId: "thr_keeper", name: "Wren" } }, now);
    const call = (input: object, threadId = "thr_keeper") => harness.behavior.callAgentTool("tavern_wake", input, { threadId });
    const { id } = JSON.parse(await call({ action: "schedule", inMinutes: 2 }) as string);
    expect(JSON.parse(await call({ action: "list" }) as string).items).toMatchObject([{ id }]);
    await expect(harness.behavior.callRpc("wakes.list", { questId })).resolves.toMatchObject({ items: [{ id }] });
    await expect(harness.behavior.callRpc("wakes.list", { threadId: "thr_keeper" })).resolves.toMatchObject({ items: [{ id }] });
    await expect(harness.behavior.callRpc("wakes.list", { threadId: "thr_unrelated" })).resolves.toEqual({ items: [], nextOffset: null });
    await expect(harness.behavior.callRpc("wakes.list", { questId },
      { experimental_caller: { kind: "plugin", pluginId: "fixture" } })).rejects.toThrow(/client/);
    expect(await call({ action: "cancel", id })).toBe("Wake cancelled.");
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("matches only new facts in its quest and falls back to the deadline just once", async () => {
  const event = { questId, at: now, kind: "ask-answered", detail: {} };
  appendHistory(db, event);
  wakes.schedule("thr_keeper", { when: { kind: "quest", is: "ask-answered" }, until: iso(2) });
  wakes.schedule("thr_keeper", { when: { kind: "work-item", is: "merged", item: "W1" }, until: iso(2) });
  wakes.schedule("thr_keeper", { when: { kind: "forge", is: "review", item: "W1" }, until: iso(2) });
  recordWakeFact(db, questId, { kind: "work-item", is: "merged", item: "W2" }, now);
  await sweep();
  expect(send).not.toHaveBeenCalled();
  appendHistory(db, event);
  recordWakeFact(db, questId, { kind: "work-item", is: "merged", item: "W1" }, now);
  await sweep();
  await sweep();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].input).toHaveLength(2);
  now += 2 * min;
  await sweep();
  await sweep();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].input).toMatchObject([{ text: expect.stringContaining("deadline reached"), visibility: "agent-only" }]);
});
