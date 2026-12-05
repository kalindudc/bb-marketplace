import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { insertAsk, applyAskAnswer, withdrawAsk } from "../../src/store/asks.ts";
import { appendHistory } from "../../src/store/history.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertRaven, routeRaven, setRavenAside } from "../../src/store/ravens.ts";
import { replaceKeeper } from "../../src/store/slots.ts";
import { createJournalStore } from "../../src/store/journal.ts";
import { insertWorker } from "../../src/store/workers.ts";

function fixture() {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, sdk: { threads: {
    get: async ({ threadId }) => makeThreadResponse({ id: threadId, archivedAt: threadId === "thr_home" ? 1 : null }),
  } } });
  disposals.push(() => harness.lifecycle.dispose());
  const db = registerTavern(bb, TAVERN);
  const addQuest = (id: string, kind: "quest" | "home" = "quest") => createQuest(db, { kind,
    shortName: id, title: id, mandate: "Check the report", keeper: { threadId: `thr_${id}`, name: "Birch" } }, 1);
  const { questId } = addQuest("report");
  const insert = (question: string, at: number) => insertAsk(db, { questId, threadId: "thr_report",
    asker: "Birch", question, why: "For the report", meanwhile: "Wait.", options: [{ label: "Go", detail: "Review it." }],
    recommendation: 1, defaultAt: null, heldActId: null, version: 1, createdAt: at });
  return { db, harness, call: harness.behavior.callRpc, questId, addQuest, insert };
}
const disposals: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const dispose of disposals.splice(0)) await dispose(); });

it("lists history newest first across days and marks only the viewed scope and snapshot", async () => {
  const { db, call, questId } = fixture();
  const other = new Date(2026, 0, 10, 12).getTime();
  for (let i = 0; i < 8; i++) appendHistory(db, { questId, at: other + i * 86_400_000, kind: "thread-failed", detail: { threadId: "thr_report", error: `Failed ${i}` } });
  const room = await call("since.list", {}) as { through: number; rows: { text: string }[]; count: number; next: number };
  expect(room).toMatchObject({ count: 8, next: 6 });
  expect(room.rows.map(row => row.text)).toEqual(["Failed 7", "Failed 6", "Failed 5", "Failed 4", "Failed 3", "Failed 2"]);
  expect(await call("since.list", { through: room.through, offset: room.next })).toMatchObject({ rows: [{ text: "Failed 1" }, { text: "Failed 0" }] });
  appendHistory(db, { questId, at: other, kind: "thread-failed", detail: { threadId: "thr_report", error: "New arrival" } });
  await call("since.markRead", { through: room.through });
  expect(await call("since.list", {})).toMatchObject({ count: 1, rows: [{ text: "New arrival" }] });
  expect(await call("since.list", { questId })).toMatchObject({ count: 9 });
});

it("searches actual questions and answers, pages results and keeps counts by decision status", async () => {
  const { db, call, questId, insert } = fixture();
  for (let i = 0; i < 21; i++) insert(`Go ahead ${i}?`, i + 1);
  const answered = insert("How long?", 22);
  applyAskAnswer(db, answered, { by: "user", surface: "slack", text: "Use the short report", at: 24 }, false);
  withdrawAsk(db, insert("Withdraw me", 23), "No longer needed", 25);
  db.prepare(`INSERT INTO held_acts (id, quest_id, actor_thread_id, kind, exact_act, target, approver, state)
    VALUES ('fixture-act', ?, 'thr_worker', 'merge', '{}', 'example.test/report', ?, 'declined')`).run(questId, questId);
  appendHistory(db, { questId, at: 26, kind: "held-act-declined", detail: { id: "fixture-act", issuer: "thr_report", check: "Review missing" } });
  const page = (filter: string, query = "", offset = 0) => call("ledger.search", { questId, filter, query, offset });
  expect(await page("all")).toMatchObject({ counts: { all: 24, open: 21, answered: 1, withdrawn: 1, alone: 1 }, next: 20 });
  expect(await page("open", "", 20)).toMatchObject({ rows: [{ question: "Go ahead 0?" }], next: null });
  expect(await page("answered", "SHORT report")).toMatchObject({ rows: [{ askId: answered.id, result: "Use the short report" }] });
  expect(await page("withdrawn", "no longer")).toMatchObject({ rows: [{ question: "Withdraw me" }] });
  expect(await page("alone", "review missing")).toMatchObject({ rows: [{ threadId: "thr_report", question: "Declined: example.test/report" }] });
  expect(await call("since.list", { questId })).toMatchObject({ rows: [
    { label: "Decided alone", decision: true, threadId: "thr_report" }, { label: "Answered from Slack", askId: answered.id },
  ] });
});

it("shows no home, then a failed home and waiting, routed, started and set-aside intake", async () => {
  const { db, call, questId, addQuest } = fixture();
  expect(await call("home.view", {})).toMatchObject({ standing: null });
  const home = addQuest("home", "home");
  const facts = { origin: "CLI" as const, author: null, typed: true, at: 1, link: null, thread: null, links: [] };
  const [waiting, routed, started, aside] = ["A goal", "A routed goal", "Start this", "A duplicate"]
    .map((text, i) => insertRaven(db, "fixture", undefined, text, facts, i + 1));
  routeRaven(db, routed.id, questId);
  routeRaven(db, started.id, questId);
  appendHistory(db, { questId, at: 7, kind: "quest-started", detail: { ravenId: started.id, startedBy: "thr_home", threadId: "thr_report" } });
  setRavenAside(db, aside.id, "Duplicate");
  expect(await call("home.view", {})).toMatchObject({ standing: { quest: { questId: home.questId }, liveness: "Failed" },
    intake: [{ id: aside.id, outcome: "Set aside", reason: "Duplicate" }, { id: started.id, outcome: "Started" },
      { id: routed.id, outcome: "Routed" }, { id: waiting.id, outcome: "Waiting" }] });
});

it("reads real workers, former Keeper and ledger count, and treats Drop as a recorded close", async () => {
  const { db, call, questId, insert } = fixture();
  replaceKeeper(db, questId, 1, "thr_new", "New holder", 2);
  insertWorker(db, { threadId: "thr_worker", questId, job: "smith", name: "Forge", family: "fixture", brief: "Review" });
  insert("Open question", 3);
  createJournalStore(db, () => {}).add("thr_new", { text: "Worker's step", owner: "thr_worker" }, questId);
  expect(await call("quest.details", { questId })).toMatchObject({ workers: [{ name: "Forge", job: "smith", liveness: "Idle", step: 1 }],
    former: [{ threadId: "thr_report", reason: "New holder" }], ledgerCount: 1 });
  await expect(call("quest.rename", { questId, name: "symbols ##" })).rejects.toThrow(/validation failed/);
  await call("quest.rename", { questId, name: "New name" });
  expect(await call("quest.view", { questId })).toMatchObject({ standing: { quest: { shortName: "new-name" } } });
  await call("quest.drop", { questId, reason: "No longer needed" });
  expect(await call("quest.view", { questId })).toMatchObject({ standing: { closed: true }, asks: [] });
  expect(await call("room.view", {})).toMatchObject([{ questId, dropped: true, steps: [{ status: "todo" }] }]);
  expect(await call("since.list", { questId })).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ text: "No longer needed" })]) });
});

it("refuses non-client access to the new page reads and writes", async () => {
  const { call, questId } = fixture();
  for (const [method, input] of [
    ["home.view", {}], ["room.view", {}], ["quest.details", { questId }], ["since.list", {}], ["since.markRead", { through: 0 }],
    ["ledger.search", { questId }], ["quest.rename", { questId, name: "No" }], ["quest.drop", { questId, reason: "No" }],
  ] as const) await expect(call(method, input, { experimental_caller: { kind: "plugin", pluginId: "fixture" } })).rejects.toThrow(/Tavern client/);
});
