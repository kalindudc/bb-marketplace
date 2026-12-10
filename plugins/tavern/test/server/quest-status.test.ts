import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultSettings } from "../../src/core/settings.ts";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createStatusService } from "../../src/server/status.ts";
import { registerTavernTools } from "../../src/server/tools/registry.ts";
import { createQuestRecord } from "../../src/server/quest-record.ts";
import { openDatabase } from "../../src/store/db.ts";
import { readHistory } from "../../src/store/history.ts";
import { setGlobalPause, setQuestHold } from "../../src/store/pause.ts";
import { createQuest } from "../../src/store/quests.ts";
import { appendStatus, latestStatus } from "../../src/store/status.ts";
import { insertWorker } from "../../src/store/workers.ts";

const hosts: ReturnType<typeof createFakePluginHost>[] = [];
afterEach(async () => { for (const { harness } of hosts.splice(0)) await harness.lifecycle.dispose(); });
const minute = 60_000;

function fixture(kind: "quest" | "home" = "quest") {
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId });
  hosts.push(host);
  const { bb, harness } = host;
  const db = openDatabase(bb.storage);
  const keeper = "thr_fixture_keeper", worker = "thr_fixture_worker";
  const { questId } = createQuest(db, { kind, title: "A rehearsal", mandate: "Check the output", keeper: { name: "Thistle", threadId: keeper } }, 0);
  insertWorker(db, { questId, threadId: worker, job: "smith", name: "Ash", family: "fixture", brief: "Render the output" });
  let at = 0, started = 0, turnId = "turn-1";
  harness.sdk.stub("threads.events.list", async () => [{ type: "turn/started", scope: { kind: "turn", turnId }, createdAt: started, seq: 8 }] as never);
  const todos = vi.fn(async () => null as null | { updatedAt: number; sourceSeq: number; items: { id: string; status: string; text: string }[] });
  harness.sdk.stub("threads.experimental_headState", async () => ({ pendingTodos: await todos() }) as never);
  const thread = (id: string, active: boolean) => makeThreadResponse({ id, status: active ? "active" : "idle", runtime: { displayStatus: active ? "active" : "idle" } });
  const send = vi.fn(async () => ({ ok: true as const, delivery: "sent" as const, messageSequence: 1 }));
  harness.sdk.stub("threads.send", send);
  harness.sdk.stub("threads.list", async () => [thread(keeper, true)]);
  const prepareSlack = vi.fn<() => (() => Promise<"sent" | "failed" | "unconfirmed">) | undefined>(() => undefined);
  const service = createStatusService(bb, db, defaultSettings, (_threadId, step) => step === "sample", prepareSlack, () => at);
  registerTavernTools(TAVERN, bb.agents, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, db, undefined, service);
  const post = (params: Record<string, unknown>, threadId = keeper) => harness.behavior.callAgentTool("tavern_status", params, { threadId });
  return { db, questId, keeper, worker, send, service, post, prepareSlack, todos,
    advance: (minutes: number) => { at = minutes * minute; }, newTurn: () => { started = at; turnId = "turn-2"; },
    start: (id = keeper) => harness.behavior.emitThreadEvent("thread.active", { thread: thread(id, true) }),
    end: (id = keeper) => harness.behavior.emitThreadEvent("thread.idle", { thread: thread(id, false), lastAssistantText: null }),
    history: () => createQuestRecord(db).history(questId, undefined, 0).rows,
    raw: () => readHistory(db, questId, 20).filter(row => row.kind === "status"),
    latest: (id = keeper) => latestStatus(db, questId, id),
  };
}

it("validates plain text, plan step and whole-minute estimates, and deduplicates text within a turn", async () => {
  const f = fixture();
  await f.start();
  for (const input of [{ text: " " }, { text: "a".repeat(281) }, { text: "Good", minutesLeft: 0 },
    { text: "Good", minutesLeft: 601 }, { text: "Good", minutesLeft: 1.5 }, { text: "Good", step: "missing" }]) {
    await expect(f.post(input)).rejects.toThrow();
  }
  await f.post({ text: "  Rendering the sample.  ", step: "sample", minutesLeft: 600 });
  await f.post({ text: "Checking the logs." });
  await f.post({ text: "Rendering the sample." });
  expect(f.raw().map(row => row.detail.text)).toEqual(["Checking the logs.", "Rendering the sample."]);
  expect(f.raw()[1].detail).toMatchObject({ turnId: "turn-1", step: "sample", minutesLeft: 600, author: "Thistle" });
  await f.end();
  f.newTurn();
  await f.start();
  await f.post({ text: "Rendering the sample." });
  expect(f.raw()[0].detail.turnId).toBe("turn-2");
});

it("folds runs in History and retains the first, last and special updates when a turn ends", async () => {
  const f = fixture();
  await f.start();
  for (const text of ["First", "Middle", "Last"]) await f.post({ text });
  expect(f.history().filter(row => row.status)).toMatchObject([{ text: "Last", earlier: [{ text: "Middle" }, { text: "First" }] }]);
  await f.end();
  expect(f.raw().map(row => row.detail.text)).toEqual(["Last", "First"]);
  expect(f.latest()).toMatchObject({ text: "Last", ended: true });
  expect(f.history().filter(row => row.status)).toMatchObject([{ text: "Last", earlier: [{ text: "First" }] }]);
});

describe("minimum for a Keeper turn", () => {
  it("steers once at five minutes and shows one automatic update five minutes later", async () => {
    const f = fixture("home");
    await f.start();
    f.advance(4); await f.service.sweep();
    expect(f.send).not.toHaveBeenCalled();
    f.advance(5); await f.service.sweep(); await f.service.sweep();
    expect(f.send).toHaveBeenCalledExactlyOnceWith({ threadId: f.keeper, mode: "steer", originPluginId: TAVERN.pluginId, input: [
      { type: "text", text: expect.stringContaining("tavern_status"), mentions: [], visibility: "agent-only" },
    ] });
    f.advance(9); await f.service.sweep();
    expect(f.latest()).toBeUndefined();
    f.advance(10); await f.service.sweep(); await f.service.sweep();
    expect(f.raw()).toHaveLength(1);
    expect(f.latest()).toMatchObject({ text: "Thistle is still working: 10 min", automatic: true, author: "Tavern", ended: false });
  });

  it.each([true, false])("includes a provider task only when it belongs to this turn (%s)", async current => {
    const f = fixture();
    await f.start();
    f.advance(5);
    await f.service.sweep();
    f.todos.mockResolvedValue({ updatedAt: current ? 5 * minute : -1, sourceSeq: current ? 10 : 7,
      items: [{ id: "sample", status: "in_progress", text: "Checking the review notes" }] });
    f.advance(10);
    await f.service.sweep();
    expect(f.latest()?.text).toBe(`Thistle is still working: 10 min${current ? " · Checking the review notes" : ""}`);
  });

  it("recovers the existing reminder without sending it again", async () => {
    const f = fixture();
    f.db.prepare("INSERT INTO status_reminders VALUES (?, ?, ?)").run(f.keeper, "turn-1", 5 * minute);
    f.advance(9);
    await f.service.recover(new AbortController().signal);
    await f.service.sweep();
    expect(f.raw()).toEqual([]);
    f.advance(10);
    await f.service.sweep();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.latest()).toMatchObject({ automatic: true });
    await f.end();
    expect(f.db.prepare("SELECT count(*) FROM status_reminders").pluck().get()).toBe(0);
  });

  it("does not post an automatic update if the Keeper replies to the reminder", async () => {
    const f = fixture();
    await f.start();
    f.advance(5);
    await f.service.sweep();
    await f.post({ text: "I am checking the final item." });
    f.advance(10);
    await f.service.sweep();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.raw()).toHaveLength(1);
    expect(f.latest()).toMatchObject({ automatic: false });
  });

  it.each(["global", "quest", "worker", "reported", "ended"] as const)("does not steer or post for a %s turn", async scenario => {
    const f = fixture();
    await f.start(scenario === "worker" ? f.worker : f.keeper);
    if (scenario === "global") setGlobalPause(f.db, true);
    if (scenario === "quest") setQuestHold(f.db, f.questId, true);
    if (scenario === "reported") await f.post({ text: "Already checked." });
    if (scenario === "ended") await f.end();
    f.advance(15); await f.service.sweep();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.raw().filter(row => row.detail.automatic)).toEqual([]);
  });
});

it("shows a worker's update before the Keeper's and clears live surfaces when the quest ends", async () => {
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId });
  hosts.push(host);
  const { bb, harness } = host;
  const db = registerTavern(bb, TAVERN);
  harness.sdk.stub("threads.get", async ({ threadId }) => makeThreadResponse({ id: threadId }));
  const keeper = "thr_report_keeper", worker = "thr_report_worker";
  const { questId } = createQuest(db, { kind: "quest", title: "A report", mandate: "Read it", keeper: { name: "Thistle", threadId: keeper } }, 0);
  insertWorker(db, { questId, threadId: worker, job: "smith", name: "Ash", family: "fixture", brief: "Write it" });
  const method = (threadId: string) => harness.behavior.callRpc("thread.quest", { threadId });
  appendStatus(db, questId, 10, { threadId: keeper, turnId: "keeper-turn", author: "Thistle", text: "Reviewing the draft." });
  expect(await method(worker)).toMatchObject({ update: { author: "Thistle" } });
  appendStatus(db, questId, 9, { threadId: worker, turnId: "worker-turn", author: "Ash", text: "Editing the draft." });
  expect(await method(worker)).toMatchObject({ update: { author: "Ash" } });
  expect(await method(keeper)).toMatchObject({ update: { author: "Thistle" } });
  db.prepare("UPDATE quests SET state = 'closed' WHERE quest_id = ?").run(questId);
  expect(await method(worker)).not.toHaveProperty("update");
  expect(await method(keeper)).not.toHaveProperty("update");
  expect(await harness.behavior.callRpc("quest.history", { questId })).toMatchObject({ rows: [
    { status: { text: "Reviewing the draft." } }, { status: { text: "Editing the draft." } },
  ] });
});

it("only attempts Slack for a raven Keeper; a pending or failed attempt never becomes sent", async () => {
  const f = fixture();
  await f.start();
  await expect(f.post({ text: "No raven here.", slack: true })).rejects.toThrow(/raven/);
  await expect(f.post({ text: "Not the Keeper.", slack: true }, f.worker)).rejects.toThrow(/Keeper/);
  let deliver!: (result: "sent" | "failed") => void;
  f.prepareSlack.mockReturnValue(() => new Promise(resolve => { deliver = resolve; }));
  await f.post({ text: "Checking the sample.", slack: true });
  expect(f.latest()?.slack).toBe("pending");
  deliver("failed");
  await vi.waitFor(() => expect(f.latest()?.slack).toBe("failed"));
  f.prepareSlack.mockReturnValue(async () => "sent");
  await f.post({ text: "Sample passed.", slack: true });
  await vi.waitFor(() => expect(f.latest()?.slack).toBe("sent"));
  await f.post({ text: "Verifying the report." });
  await f.end();
  expect(f.raw().map(row => row.detail.slack)).toEqual([undefined, "sent", "failed"]);
});
