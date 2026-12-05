import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { LEDGER_PAGE_SIZE } from "../../src/core/ledger.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { applyAskAnswer, insertAsk, withdrawAsk } from "../../src/store/asks.ts";
import { appendHistory } from "../../src/store/history.ts";
import { setQuestHold } from "../../src/store/pause.ts";
import { replaceKeeper } from "../../src/store/slots.ts";
import { writePlan } from "../../src/store/plans.ts";
import { createQuest } from "../../src/store/quests.ts";
import { expectPlainWords } from "../fixtures/plain-words.ts";

function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId,
    sdk: { threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) } } });
  const db = registerTavern(bb, TAVERN);
  const { questId } = createQuest(db, { kind: "quest", title: "Review the draft", shortName: "draft",
    mandate: "Read the draft and give feedback", keeper: { threadId: "thr_fixture", name: "Wren" } }, 1);
  const call = (method: string, input: object = {}) => harness.behavior.callRpc(method, { questId, ...input });
  const event = (kind: string, at: number, detail: Record<string, unknown> = {}) =>
    appendHistory(db, { questId, kind, at, detail });
  const ask = (question: string, createdAt: number) => insertAsk(db, {
    questId, question, createdAt, threadId: "thr_fixture", asker: "Wren", why: "A choice matters.",
    meanwhile: "Waiting", defaultAt: null, options: [{ label: "Keep", detail: "Keep the draft." }],
    recommendation: 1, heldActId: null, version: 3,
  });
  return { db, call, event, ask, questId, dispose: () => harness.lifecycle.dispose() };
}

it("keeps the latest Keeper report and then the approved close, with its saved note and frozen results", async () => {
  const { db, call, event, ask, questId, dispose } = setup();
  try {
    event("keeper-check", 2, { threadId: "thr_fixture", summary: `Checked ${questId} with thr_fixture.` });
    event("worker-report", 3, { summary: "A newer worker report" });
    expect(await call("quest.view")).toMatchObject({ outcome: { kind: "latest", keeper: "Wren",
      summary: "Checked Review the draft with Wren.", at: 2 } });
    writePlan(db, questId, { changeCount: 1, doneWhen: [{ id: "review", text: "Draft reviewed" }],
      notes: [], rules: [], deliverables: [] });
    const closing = ask("Close this quest?", 4);
    applyAskAnswer(db, closing, { by: "user", surface: "slack", at: 5, text: "Close", option: 1 }, false);
    await call("quest.close", { summary: "The draft is reviewed.", notDone: "Nothing outstanding.",
      doneWhen: [{ id: "review", evidence: "not met" }] });
    // A direct user close and a Keeper-requested close share the same stored claims.
    expect(await call("quest.view")).toMatchObject({ outcome: { kind: "closed", decidedBy: "You in Tavern",
      summary: "The draft is reviewed.", notDone: null, note: true, criteria: [{ text: "Draft reviewed", met: false }] } });
    const history = db.prepare<[string], { detail: string }>("SELECT detail FROM history WHERE quest_id = ? AND kind = 'quest-closed'").get(questId)!;
    db.prepare("UPDATE history SET detail = ? WHERE quest_id = ? AND kind = 'quest-closed'").run(JSON.stringify({
      ...JSON.parse(history.detail), approval: { source: "ask", askId: closing.id },
    }), questId);
    expect(await call("quest.view")).toMatchObject({ outcome: { kind: "closed", decidedBy: "You chose “Close” in Slack" } });
  } finally { await dispose(); }
});

it("shows a dropped quest without pretending completed criteria were met", async () => {
  const { call, dispose } = setup();
  try {
    await call("quest.drop", { reason: "The draft was superseded." });
    expect(await call("quest.view")).toMatchObject({ standing: { state: "Dropped" }, outcome: { kind: "dropped", summary: "The draft was superseded.",
      notDone: null, criteria: [] } });
  } finally { await dispose(); }
});

it("lists answered, withdrawn and held-act decisions newest first, with readable receipts", async () => {
  const { db, call, event, ask, questId, dispose } = setup();
  try {
    const older = ask("Which draft?", 2);
    applyAskAnswer(db, older, { by: "user", surface: "thread", at: 7, text: "Keep", option: 1, note: "Use the short one." }, false);
    const newer = ask("Send the draft?", 3);
    withdrawAsk(db, newer, `See ${older.id} v3`, 9);
    ask("Still open?", 10);
    db.prepare("INSERT INTO held_acts (id, quest_id, actor_thread_id, kind, exact_act, target, approver, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("held-fixture", questId, "thr_fixture", "merge", "{}", "Draft change", questId, "declined");
    event("held-act-declined", 8, { id: "held-fixture", issuer: "thr_fixture", check: "Waiting for review" });
    event("held-act-refused-at-use", 6, { id: "held-fixture", reason: "Draft changed" });
    expect(await call("quest.decisions")).toMatchObject({ rows: [
      { status: "withdrawn", question: "Send the draft?", result: "See Which draft?", at: 9 },
      { status: "alone", question: "Declined: Draft change", result: "Waiting for review", by: "Wren", surface: "Tavern", at: 8 },
      { status: "answered", question: "Which draft?", result: "Keep", note: "Use the short one.", by: "You", surface: "Thread reply", at: 7 },
      { status: "alone", question: "Refused: Draft change", result: "Draft changed", by: "Tavern", at: 6 },
    ], next: null });
  } finally { await dispose(); }
});

it("shows plan titles and preserves old machine notes as source in both history streams", async () => {
  const { call, db, event, questId, dispose } = setup();
  const baseline = Array.from({ length: 24 }, (_, i) => `${7120 + i}=f133abc,4,02-03T10:20,OPEN,WAIT`).join(" | ");
  const telemetry = "last=09:40 open=24 inbox=0 pending=0 next=15m backoff=15/30/60/120m";
  try {
    event("plan-changed", 2, { threadId: "thr_fixture", section: "notes", id: "baseline", text: baseline });
    event("plan-changed", 3, { threadId: "thr_fixture", section: "notes", noteTitles: ["Review baseline", "Open PRs"], text: telemetry });
    event("keeper-check", 4, { threadId: "thr_fixture", summary: "I checked 24 pull requests. None needs your reply. I will check again in 15 minutes." });
    const events = [{ text: "Wren updated 2 plan notes: Review baseline, Open PRs", source: telemetry },
      { text: "Wren updated the Keeper’s plan notes.", source: baseline }];
    for (const method of ["quest.history", "since.list"]) {
      const { rows } = await call(method) as { rows: { label: string; text: string; source?: string }[] };
      expect(rows.filter(row => row.label === "Plan changed")).toMatchObject(events);
      expectPlainWords(rows.flatMap(row => [row.label, row.text]));
    }
    const mandate = 'Read the example: qst_example. Keep {"first": {"second": 1}} in the notes.';
    db.prepare("UPDATE quests SET mandate = ? WHERE quest_id = ?").run(mandate, questId);
    expect(await call("quest.view")).toMatchObject({ standing: { quest: { mandate } }, outcome: { summary: expect.stringContaining("24 pull requests") } });
  } finally { await dispose(); }
});

it("presents the same Keeper change in the quest headline and its history", async () => {
  const { db, call, questId, dispose } = setup();
  try {
    replaceKeeper(db, questId, 1, "thr_next", "Replaced from Tavern", Date.now(), { name: "Alder" });
    const line = "Alder took over from Wren when you replaced the Keeper.";
    expect(await call("quest.view")).toMatchObject({ takeover: { line, at: expect.any(Number) } });
    expect(await call("quest.history")).toMatchObject({ rows: [{ label: "Keeper replaced", text: line }] });
    expectPlainWords([line]);
  } finally { await dispose(); }
});

it("marks in-flight and interrupted sends without promoting them to Keeper reports", async () => {
  const { call, event, dispose } = setup();
  try {
    event("keeper-check", 2, { threadId: "thr_fixture", summary: "The first review is ready." });
    event("raven-reply", 3, { delivery: "attempted", report: true, body: "A second review is ready." });
    event("raven-reply", 4, { delivery: "unconfirmed", report: true, body: "A third review is ready." });
    expect(await call("quest.history")).toMatchObject({ rows: [
      { label: "Raven delivery not confirmed", caption: expect.stringContaining("Check the source chat") },
      { label: "Raven reply attempted", caption: expect.stringContaining("No delivery result yet") },
      { label: "Keeper check" },
    ] });
    expect(await call("quest.view")).toMatchObject({ outcome: { at: 2, summary: "The first review is ready." } });
  } finally { await dispose(); }
});

it("selects an exact decision even when a newer question quotes its ID", async () => {
  const { call, ask, dispose } = setup();
  try {
    const exact = ask("Which draft should we keep?", 2);
    ask(`Close the work after ${exact.id} v3?`, 3);
    expect(await call("ledger.search", { query: exact.id })).toMatchObject({ rows: [{ question: expect.stringContaining("Close the work") }, { id: exact.id }] });
    expect(await call("ledger.record", { anchor: exact.id })).toMatchObject({ id: exact.id, question: "Which draft should we keep?" });
    expect(await call("ledger.record", { anchor: "ca6d559a-fb14-44a3-ab87-faa6f09b3780" })).toBeNull();
  } finally { await dispose(); }
});

it("keeps every history page after Mark read and leaves later arrivals new", async () => {
  const { db, call, event, questId, dispose } = setup();
  try {
    event("quest-started", 1, { threadId: "thr_fixture", startedBy: "raven", ravenId: "raven-demo" });
    setQuestHold(db, questId, true, 2);
    setQuestHold(db, questId, true, 2);
    setQuestHold(db, questId, false, 3);
    for (let i = 0; i < LEDGER_PAGE_SIZE; i++) event("worker-report", i + 4, { summary: `Report ${i}`, threadId: "thr_fixture" });
    const first = await call("quest.history") as { through: number; next: number; count: number; rows: { id: number; unread: boolean }[] };
    expect(first).toMatchObject({ count: LEDGER_PAGE_SIZE + 3, next: LEDGER_PAGE_SIZE });
    expect(first.rows).toHaveLength(LEDGER_PAGE_SIZE);
    expect(first.rows.every(row => row.unread)).toBe(true);
    event("raven-reply", LEDGER_PAGE_SIZE + 4, { body: "The newest reply." });
    await call("since.markRead", { through: first.through });
    const refreshed = await call("quest.history") as typeof first;
    expect(refreshed.count).toBe(1);
    expect(refreshed.rows).toHaveLength(LEDGER_PAGE_SIZE);
    expect(refreshed.rows.filter(row => row.unread)).toEqual([expect.objectContaining({ label: "Raven reply · delivery not recorded", unread: true })]);
    expect(await call("quest.history", { through: first.through })).toMatchObject({ count: 0, next: first.next,
      rows: first.rows.map(({ id }) => ({ id, unread: false })) });
    expect(await call("quest.history", { through: first.through, offset: first.next })).toMatchObject({ count: 0, next: null, rows: [
      { label: "Resumed", unread: false }, { label: "Paused", unread: false }, { label: "Started", text: "Wren started this quest from a raven.", unread: false },
    ] });
  } finally { await dispose(); }
});
