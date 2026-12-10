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
import { LEDGER_PAGE_SIZE } from "../../src/core/ledger.ts";
import { recordProbe, writeCharter } from "../../src/store/probes.ts";
import { insertVerdict } from "../../src/store/verdicts.ts";

function fixture() {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, sdk: { threads: {
    get: async ({ threadId }) => makeThreadResponse({ id: threadId, archivedAt: ["thr_home", "thr_archived"].includes(threadId) ? 1 : null }),
  } } });
  disposals.push(() => harness.lifecycle.dispose());
  const db = registerTavern(bb, TAVERN);
  const addQuest = (id: string, kind: "quest" | "home" | "outpost" = "quest") => createQuest(db, { kind,
    shortName: id, title: id, mandate: "Check the report", keeper: { threadId: `thr_${id}`, name: "Birch" } }, 1);
  const { questId } = addQuest("report");
  const insert = (question: string, at: number) => insertAsk(db, { questId, threadId: "thr_report",
    asker: "Birch", question, why: "For the report", meanwhile: "Wait.", options: [{ label: "Go", detail: "Review it." }],
    recommendation: 1, defaultAt: null, heldActId: null, version: 1, createdAt: at });
  return { db, harness, call: harness.behavior.callRpc, questId, addQuest, insert };
}
const disposals: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const dispose of disposals.splice(0)) await dispose(); });

it("counts today's actual closures and your answers, not drops, defaults or earlier events", async () => {
  const { db, call, questId, insert } = fixture();
  const dropped = createQuest(db, { kind: "quest", title: "Dropped report", mandate: "Review",
    keeper: { name: "Cove", threadId: "thr_dropped" } }, 0);
  appendHistory(db, { questId, at: 4, kind: "quest-closed", detail: {} });
  appendHistory(db, { questId, at: 6, kind: "quest-closed", detail: {} });
  appendHistory(db, { questId: dropped.questId, at: 7, kind: "quest-closed", detail: { dropped: "outdated" } });
  const answered = insert("Which report?", 8);
  applyAskAnswer(db, answered, { by: "user", surface: "slack", text: "The blue one", at: 9 }, false);
  appendHistory(db, { questId, at: 10, kind: "ask-answered", detail: { answer: { by: "default" } } });
  expect(await call("room.tally", { start: 5, end: 11 })).toEqual({ closed: 1, answered: 1 });
  expect(await call("room.tally", { start: 7, end: 9 })).toEqual({ closed: 0, answered: 0 });
});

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

it("groups 66 plan changes across quests before paging and keeps their records after marking read", async () => {
  const { db, call, questId, addQuest } = fixture();
  const quests = [questId, addQuest("survey").questId, addQuest("watch", "outpost").questId];
  for (let i = 0; i < 66; i++) appendHistory(db, { questId: quests[i % 3], at: i + 2,
    kind: "plan-changed", detail: { section: "notes", threadId: "thr_report", text: "last=09:40 open=24" } });
  const input = { questId: quests[2], kind: "plan-changed" };
  const before = await call("since.groups", {}) as { through: number };
  expect(before).toMatchObject({ count: 66, next: null, groups: [...quests].reverse().map(id => ({
    questId: id, count: 22, kinds: [{ kind: "plan-changed", count: 22, unread: 22 }],
  })) });
  const page = await call("since.list", { ...input, through: before.through }) as { next: number; count: number; rows: { id: number }[] };
  expect(page).toMatchObject({ count: 22, next: LEDGER_PAGE_SIZE,
    rows: expect.arrayContaining([expect.objectContaining({ label: "Plan changed", source: "last=09:40 open=24" })]) });
  expect(await call("since.list", { ...input, through: before.through, offset: page.next })).toMatchObject({ next: null, rows: [{}, {}] });
  appendHistory(db, { questId: quests[0], at: 70, kind: "plan-changed", detail: { text: "Review the south trail." } });
  await call("since.markRead", { through: before.through });
  expect(await call("since.groups", {})).toMatchObject({ count: 1, groups: [quests[0], quests[2], quests[1]].map((id, i) => ({
    questId: id, count: i === 0 ? 23 : 22, kinds: [{ count: i === 0 ? 23 : 22, unread: i === 0 ? 1 : 0 }],
  })) });
  expect(await call("since.list", { ...input, through: before.through })).toMatchObject({ rows: page.rows });
  expect(await call("since.groups", { questId })).toMatchObject({ count: 23, groups: [{ count: 23 }] });
});

it("pages whole quest groups at one snapshot, independent of the room read marker", async () => {
  const { db, call, addQuest } = fixture();
  const ids = Array.from({ length: 8 }, (_, i) => addQuest(`walk-${i}`).questId);
  for (const [i, questId] of ids.entries()) appendHistory(db, { questId, at: i + 1,
    kind: "plan-changed", detail: { text: "Review the trail." } });
  const first = await call("since.groups", {}) as { through: number; next: number };
  expect(first).toMatchObject({ count: 8, next: 6, groups: ids.slice(2).reverse().map(questId => ({ questId })) });
  appendHistory(db, { questId: ids[0], at: 50, kind: "plan-changed", detail: { text: "Check the trail surface." } });
  await call("since.markRead", { through: first.through });
  const earlier = await call("since.groups", { through: first.through, offset: first.next });
  expect(earlier).toMatchObject({ count: 0, next: null, groups: ids.slice(0, 2).reverse().map(questId => ({ questId, count: 1 })) });
});

it("peeks at the current Keeper, the verified steps and the oldest question in plain words", async () => {
  const { db, call, questId, insert } = fixture();
  const oldest = insert("Should I recheck the readings in thr_sample?", 2);
  insert("Can I share the report?", 3);
  const journal = createJournalStore(db, () => {});
  journal.add("thr_report", { text: "Check readings" }, questId);
  journal.add("thr_report", { text: "Share report" }, questId);
  db.prepare("UPDATE journal SET entries = json_set(entries, '$[0].status', 'verified') WHERE thread_id = ?").run("thr_report");
  expect(await call("quest.peek", { questId })).toMatchObject({
    standing: { quest: { questId }, keeper: { name: "Birch" }, state: "Needs you" },
    verified: 1, total: 2, ask: { id: oldest.id, question: "Should I recheck the readings in a thread?" },
  });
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

it("shows no home, then an archived home and waiting, routed, started and set-aside intake", async () => {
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
  expect(await call("home.view", {})).toMatchObject({ standing: { quest: { questId: home.questId }, liveness: "Archived", keeperFailed: true, state: "Keeper archived" },
    intake: [{ id: aside.id, outcome: "Set aside", reason: "Duplicate" }, { id: started.id, outcome: "Started" },
      { id: routed.id, outcome: "Routed" }, { id: waiting.id, outcome: "Waiting" }] });
});

it("credits the original Home Keeper separately from the current Keeper", async () => {
  const { db, call, questId, addQuest } = fixture();
  const home = addQuest("home", "home");
  replaceKeeper(db, home.questId, 1, "thr_new_home", "New Home Keeper", 8, { name: "Ash" });
  db.prepare("UPDATE slot_holders SET name = 'Maple' WHERE thread_id = 'thr_home'").run();
  appendHistory(db, { questId, at: 7, kind: "quest-started",
    detail: { startedBy: "thr_home", threadId: "thr_report" } });
  expect(await call("room.view", {})).toEqual(expect.arrayContaining([
    expect.objectContaining({ questId, startedBy: "Maple" }),
  ]));
});

it("reads just the selected board trails without loading ended work or failing on a stale row", async () => {
  const { call, questId, addQuest } = fixture();
  const other = addQuest("other");
  expect(await call("room.view", { questIds: [other.questId, "qst_missing", other.questId] }))
    .toMatchObject([{ questId: other.questId }]);
  expect(await call("room.view", {})).toEqual(expect.arrayContaining([expect.objectContaining({ questId })]));
});

it("caps recent intake by the saved setting, pages earlier items without overlap and keeps direct links", async () => {
  const { db, call, addQuest } = fixture();
  addQuest("home", "home");
  const facts = { origin: "CLI" as const, author: null, typed: true, at: 1, link: null, thread: null, links: [] };
  const total = LEDGER_PAGE_SIZE + 7;
  const ravens = Array.from({ length: total }, (_, i) => insertRaven(db, "fixture", undefined, `Goal ${i}`, facts, i + 1)).reverse();
  expect(await call("settings.list", {})).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "intakeItemsShown", section: "ravens", label: "Recent items shown", value: 5 }),
  ]));
  expect(await call("home.view", {})).toMatchObject({ intakeCount: total, intake: ravens.slice(0, 5).map(({ id }) => ({ id })) });
  await expect(call("settings.write", { key: "intakeItemsShown", value: 0, before: 5 })).rejects.toThrow();
  await call("settings.write", { key: "intakeItemsShown", value: 2, before: 5 });
  expect(await call("home.view", {})).toMatchObject({ intakeCount: total, intake: ravens.slice(0, 2).map(({ id }) => ({ id })) });
  expect(await call("home.intake", {})).toMatchObject({ rows: ravens.slice(2, 2 + LEDGER_PAGE_SIZE).map(({ id }) => ({ id })), next: LEDGER_PAGE_SIZE });
  expect(await call("home.intake", { offset: LEDGER_PAGE_SIZE })).toMatchObject({
    rows: ravens.slice(2 + LEDGER_PAGE_SIZE).map(({ id }) => ({ id })), next: null,
  });
  const { id } = ravens.at(-1)!;
  expect(await call("home.view", { intakeId: id })).toMatchObject({ intake: [{ id }] });
});

it("reads real workers, former Keeper and ledger count, and treats Drop as a recorded close", async () => {
  const { db, call, questId, insert } = fixture();
  const { slot } = replaceKeeper(db, questId, 1, "thr_new", "New holder", 2);
  const line = `${slot.name} took over from Birch`;
  insertWorker(db, { threadId: "thr_worker", questId, job: "smith", name: "Forge", family: "fixture", brief: "Review" });
  insert("Open question", 3);
  createJournalStore(db, () => {}).add("thr_new", { text: "Worker's step", owner: "thr_worker" }, questId);
  expect(await call("quest.details", { questId })).toMatchObject({ workers: [{ name: "Forge", job: "smith", liveness: "Idle", step: 1 }],
    former: [{ threadId: "thr_report", name: "Birch", successorName: slot.name, reason: "New holder" }], ledgerCount: 1 });
  expect(await call("since.list", { questId })).toMatchObject({ rows: [{ text: `${line}. Reason: New holder.` }] });
  await expect(call("quest.rename", { questId, name: "symbols ##" })).rejects.toThrow(/validation failed/);
  await call("quest.rename", { questId, name: "New name" });
  expect(await call("quest.view", { questId })).toMatchObject({ standing: { quest: { shortName: "new-name" } } });
  await call("quest.drop", { questId, reason: "No longer needed" });
  expect(await call("quest.view", { questId })).toMatchObject({ standing: { closed: true }, asks: [] });
  expect(await call("room.view", {})).toMatchObject([{ questId, dropped: true, steps: [{ status: "todo" }] }]);
  expect(await call("since.list", { questId })).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ text: "No longer needed" })]) });
});

it("keeps an archived quest out of blocked and drops it from the client without its Keeper", async () => {
  const { call, addQuest, harness } = fixture();
  const { questId } = addQuest("archived");
  expect(await call("needs.list", {})).toMatchObject({
    blocked: [], standings: expect.arrayContaining([expect.objectContaining({ quest: expect.objectContaining({ questId }), state: "Keeper archived" })]),
  });
  await expect(call("quest.drop", { questId, reason: "No longer needed" }, { experimental_caller: { kind: "plugin", pluginId: "fixture" } })).rejects.toThrow(/client/);
  const reads = harness.inspection.sdk.callsTo("threads.get").length;
  expect(await call("quest.drop", { questId, reason: "No longer needed" })).toMatchObject({ state: "closed" });
  expect(harness.inspection.sdk.callsTo("threads.get")).toHaveLength(reads);
  expect(await call("room.view", {})).toEqual(expect.arrayContaining([expect.objectContaining({ questId, dropped: true })]));
});

it("defaults to the Tavern row and saves visibility per thread independently of the appearance setting", async () => {
  const { call, addQuest } = fixture();
  addQuest("survey");
  const report = { threadId: "thr_report" };
  const survey = { threadId: "thr_survey" };
  expect(await call("thread.quest", report)).toMatchObject({ questWidget: "row", rowHidden: false });
  await call("thread.setQuestRow", { ...report, hidden: true });
  expect(await call("thread.quest", report)).toMatchObject({ rowHidden: true });
  expect(await call("thread.quest", survey)).toMatchObject({ rowHidden: false });
  await call("settings.write", { key: "questWidget", value: "context", before: "row" });
  expect(await call("thread.quest", survey)).toMatchObject({ questWidget: "context", rowHidden: false });
  await expect(call("thread.setQuestRow", report)).rejects.toThrow(/Tavern settings/);
  await call("settings.write", { key: "questWidget", value: "row", before: "context" });
  expect(await call("thread.quest", report)).toMatchObject({ questWidget: "row", rowHidden: true });
  await expect(call("thread.setQuestRow", report, { experimental_caller: { kind: "plugin", pluginId: "fixture" } })).rejects.toThrow(/client/);
  expect(await call("thread.setQuestRow", report)).toEqual({ hidden: false });
  expect(await call("thread.quest", report)).toMatchObject({ rowHidden: false });
  await expect(call("thread.setQuestRow", { threadId: "thr_unrelated", hidden: true })).rejects.toThrow(/quest/);
});

it("reads role-specific thread identity and the worker's own brief", async () => {
  const { db, call, questId, addQuest } = fixture();
  const home = addQuest("home", "home");
  const { slot } = replaceKeeper(db, questId, 1, "thr_current", "Fixture handoff", 2);
  insertWorker(db, { threadId: "thr_worker", questId, job: "smith", name: "Forge", family: "fixture", brief: "Read the report." });
  for (const [threadId, job, quest, former] of [
    ["thr_current", "keeper", questId, false],
    ["thr_worker", "smith", questId, false],
    ["thr_home", "home-keeper", home.questId, false],
    ["thr_report", "keeper", questId, true],
  ]) expect(await call("thread.quest", { threadId })).toMatchObject({ questId: quest, kind: job === "home-keeper" ? "home" : "quest", job, former });
  expect(await call("thread.quest", { threadId: "thr_report" })).toMatchObject({ holderName: "Birch", keeper: { name: slot.name },
    takeover: { line: `${slot.name} took over from Birch. Reason: Fixture handoff.`, reason: "Fixture handoff" } });
  expect(await call("thread.quest", { threadId: "thr_current" })).toMatchObject({ holderName: slot.name });
  expect(await call("thread.quest", { threadId: "thr_unrelated" })).toBeNull();
  expect(await call("thread.workerRecord", { threadId: "thr_worker" })).toMatchObject({
    brief: "Read the report.", reports: [], messages: [], checks: [], costAtEnd: null,
  });
  expect(await call("thread.workerRecord", { threadId: "thr_current" })).toBeNull();
  expect(await call("thread.workerBrief", { threadId: "thr_worker" })).toBe("Read the report.");
  expect(await call("thread.workerBrief", { threadId: "thr_current" })).toBeNull();
});

it("reads worker cost only when the release snapshot is missing", async () => {
  const { db, call, questId, harness } = fixture();
  const threadId = "thr_worker";
  insertWorker(db, { threadId, questId, job: "warden", name: "Forge", family: "fixture", brief: "Read the report." });
  harness.sdk.stub("plugins.callRpc", async () => ({ threads: [{ threadId, cost: 1.44 }] }));
  expect(await call("thread.workerRecord", { threadId })).toMatchObject({ costAtEnd: null, currentCost: 1.44 });
  db.prepare("UPDATE workers SET state = 'released' WHERE thread_id = ?").run(threadId);
  expect(await call("thread.workerRecord", { threadId })).toMatchObject({ costAtEnd: null, currentCost: 1.44 });
  db.prepare("UPDATE workers SET cost_at_end = 2 WHERE thread_id = ?").run(threadId);
  expect(await call("thread.workerRecord", { threadId })).toMatchObject({ costAtEnd: 2, currentCost: null });
  expect(harness.inspection.sdk.callsTo("plugins.callRpc")).toHaveLength(2);
});

it("projects a worker's real job beside the outpost crest in the ask and queue", async () => {
  const { db, call, addQuest } = fixture();
  const { questId } = addQuest("beacon", "outpost");
  const threadId = "thr_warden";
  insertWorker(db, { threadId, questId, job: "warden", name: "Loam", family: "fixture", brief: "Check the lantern." });
  const { id } = insertAsk(db, { questId, threadId, asker: "Loam", question: "Retest?", why: "The build changed.",
    meanwhile: "Checking the notes.", options: [{ label: "Yes", detail: "Retest." }], recommendation: 1,
    defaultAt: null, heldActId: null, version: 1, createdAt: 10 });
  const identity = { kind: "outpost", job: "warden" };
  expect(await call("ask.get", { id })).toMatchObject({ identity });
  expect(await call("needs.list", {})).toMatchObject({ queue: [{ kind: "ask", item: { id, identity } }] });
});

it("counts and pages quest work with tracks and states, excluding other quests", async () => {
  const { db, call, questId, addQuest, insert } = fixture();
  const other = addQuest("other").questId;
  const work = db.prepare("INSERT INTO work_items (quest_id, id, kind, title, track, state, updated_at) VALUES (?, ?, 'pr', ?, 'Report', 'planned', ?)");
  work.run(other, "not-shared", "Other quest", 100);
  for (let i = 0; i <= LEDGER_PAGE_SIZE; i++) work.run(questId, `work-${i}`, `Work item ${i}`, i);
  insert("One decision", 1);
  insertWorker(db, { threadId: "thr_worker", questId, job: "smith", name: "Flint", family: "fixture", brief: "Work on the report" });
  db.prepare("UPDATE work_items SET state = 'approved', owner_thread_id = 'thr_worker' WHERE quest_id = ? AND id = 'work-0'").run(questId);
  expect(await call("quest.view", { questId })).toMatchObject({ workCounts: [
    { state: "approved", count: 1 }, { state: "planned", count: LEDGER_PAGE_SIZE },
  ], prsNeedKeeper: 1, ledgerCount: 1 });
  const page = await call("work.list", { questId }) as { items: unknown[]; nextOffset: number };
  expect(page.items).toHaveLength(LEDGER_PAGE_SIZE);
  expect(page.items[0]).toMatchObject({ id: "work-0", state: "approved", owner: "thr_worker", needsKeeper: true, track: "Report" });
  expect(page.nextOffset).toBe(LEDGER_PAGE_SIZE);
  expect(await call("work.list", { questId, offset: page.nextOffset })).toMatchObject({
    items: [{ id: "work-1", track: "Report", state: "planned" }], nextOffset: null,
  });
  expect(await call("work.list", { questId, query: "report", state: "approved" })).toMatchObject({ items: [{ id: "work-0" }], nextOffset: null });
  expect(await call("work.list", { questId, query: "other quest" })).toEqual({ items: [], nextOffset: null });
});

it("counts actual open and merged pull requests and distinct deploy records for the quest summary", async () => {
  const { db, call, questId, addQuest } = fixture();
  const other = addQuest("other").questId;
  const insert = db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, state, url, updated_at)
    VALUES (?, ?, ?, 'Fixture', 'Report', ?, ?, 1)`);
  insert.run(questId, "draft", "pr", "draft", "https://example.com/pull/1");
  insert.run(questId, "deployed-pr", "pr", "deployed", "https://example.com/pull/2");
  insert.run(questId, "unopened", "pr", "planned", null);
  insert.run(questId, "closed-pr", "pr", "closed", "https://example.com/pull/3");
  insert.run(questId, "deployment", "deploy", "deployed", null);
  insert.run(other, "other-pr", "pr", "in-review", "https://example.com/pull/4");
  db.prepare(`INSERT INTO deployments (id, forge, repository, event_id, environment, state, sha, at)
    VALUES (1, 'fixture', 'repo', 'event', 'preview', 'success', 'abc', 1)`).run();
  const link = db.prepare("INSERT INTO work_deployments (quest_id, item, deployment) VALUES (?, ?, 1)");
  link.run(questId, "deployed-pr");
  link.run(questId, "deployment");
  link.run(other, "other-pr");
  expect(await call("quest.view", { questId })).toMatchObject({ workSummary: { openPrs: 1, mergedPrs: 1, deploys: 1 } });
  expect(await call("quest.view", { questId: other })).toMatchObject({ workSummary: { openPrs: 1, mergedPrs: 0, deploys: 1 } });
});

it("reads the last probe status change, worker verdict and standing rounds without treating rounds as findings", async () => {
  const { db, call, addQuest } = fixture();
  const { questId } = addQuest("harbour", "outpost");
  const path = "/tmp/demo/probe";
  writeCharter(db, questId, { instructions: "Watch the preview", probes: [path, "/tmp/demo/not-run"], paths: ["preview/**"], links: [], projects: [] });
  recordProbe(db, questId, path, 2, "ok", "Working", 2);
  recordProbe(db, questId, path, 3, "warn", "Slow", 2);
  recordProbe(db, questId, path, 4, "warn", "Still slow", 2);
  insertWorker(db, { threadId: "thr_warden", questId, job: "warden", name: "Reef", family: "fixture", brief: "Check preview", roundIntervalMs: 60_000 });
  insertVerdict(db, { id: "verdict-1", questId, result: "verified", checker: "thr_warden", maker: "thr_harbour",
    commit: "a".repeat(40), tree: "b".repeat(40), checkerFamily: "fixture", makerFamily: "maker", evidence: "Test passed", makerConfirmed: true });
  appendHistory(db, { questId, at: 5, kind: "worker-round-done", detail: { threadId: "thr_warden" } });
  appendHistory(db, { questId, at: 6, kind: "worker-report", detail: { threadId: "thr_warden", summary: "Discovered a stale check" } });
  expect(await call("quest.view", { questId })).toMatchObject({ outpost: {
    instructions: "Watch the preview", paths: ["preview/**"],
    probes: [{ path, status: "warn", changedAt: 3, summary: "Still slow" }, { status: null, changedAt: null }],
    rounds: [{ name: "Reef", at: 5 }],
  } });
  expect(await call("quest.details", { questId })).toMatchObject({ workers: [{ verdict: { result: "verified", commit: "a".repeat(40), tree: "b".repeat(40) } }] });
  expect(await call("since.list", { questId })).toMatchObject({ count: 1, rows: [{ label: "Worker report", text: "Discovered a stale check", caption: "Reef" }] });
});

it("reports merges, deploy failures, unblocked tracks and spend holds as distinct catch-up records", async () => {
  const { db, call, questId } = fixture();
  const askId = "914ecb1e-834b-45c8-99ad-aa3e637a0812";
  for (const [kind, detail] of [
    ["work-state", { id: "W1", to: "merged" }], ["forge-event", { id: "W2", event: "deploy-failed" }],
    ["work-unblocked", { dependency: "W1", items: [{ id: "W3", track: "Webhook" }, { id: "W4", track: "Webhook" }] }],
    ["spend-held", { usd: 25, cap: 25, askId }], ["work-state", { id: "W5", to: "in-review" }],
  ] as const) appendHistory(db, { questId, kind, detail, at: 1 });
  expect(await call("since.list", { questId })).toMatchObject({ count: 4, rows: [
    { label: "Spend held", text: "Spend $25 of $25" }, { label: "Work unblocked", text: "Webhook" },
    { label: "Deploy failed" }, { label: "Merged" },
  ] });
});

it("filters the complete quest history before paging and keeps the list of available kinds", async () => {
  const { db, call, questId, addQuest } = fixture();
  for (let i = 0; i <= LEDGER_PAGE_SIZE; i++) {
    appendHistory(db, { questId, at: i, kind: "worker-report", detail: { summary: `Report ${i}` } });
  }
  appendHistory(db, { questId, at: 100, kind: "forge-event", detail: { event: "check-success", count: 3 } });
  appendHistory(db, { questId: addQuest("other").questId, at: 101, kind: "keeper-check", detail: {} });
  const page = await call("quest.history", { questId, kind: "worker-report" }) as { rows: { text: string }[]; through: number };
  expect(page).toMatchObject({ kinds: ["forge-event", "worker-report"], next: LEDGER_PAGE_SIZE });
  expect(page.rows.map(({ text }) => text)).toEqual(Array.from({ length: LEDGER_PAGE_SIZE }, (_, i) => `Report ${LEDGER_PAGE_SIZE - i}`));
  expect(await call("quest.history", { questId, kind: "worker-report", through: page.through, offset: LEDGER_PAGE_SIZE }))
    .toMatchObject({ next: null, rows: [{ text: "Report 0" }] });
  expect(await call("quest.history", { questId, kind: "forge-event" }))
    .toMatchObject({ next: null, rows: [{ label: "Check passed", count: 3 }] });
});

it("refuses non-client access to the new page reads and writes", async () => {
  const { call, questId } = fixture();
  for (const [method, input] of [
    ["home.view", {}], ["home.intake", {}], ["room.view", {}], ["quest.details", { questId }], ["since.list", {}], ["since.markRead", { through: 0 }],
    ["ledger.search", { questId }], ["work.list", { questId, offset: 0 }], ["wakes.list", { threadId: "thr_worker" }], ["quest.retire", { questId }], ["thread.workerBrief", { threadId: "thr_worker" }], ["thread.workerRecord", { threadId: "thr_worker" }],
    ["quest.rename", { questId, name: "No" }], ["quest.drop", { questId, reason: "No" }],
    ["quest.history", { questId }], ["quest.decisions", { questId }], ["since.groups", {}], ["quest.peek", { questId }],
  ] as const) await expect(call(method, input, { experimental_caller: { kind: "plugin", pluginId: "fixture" } })).rejects.toThrow(/Tavern client/);
});
