import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import type { QuestId } from "../../src/core/ids.ts";
import { DAY_MS } from "../../src/core/insights.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { createInsights } from "../../src/server/insights.ts";
import { createSpend, type InsightCostReader } from "../../src/server/spend.ts";
import { openDatabase } from "../../src/store/db.ts";
import { appendHistory } from "../../src/store/history.ts";
import { createSlot } from "../../src/store/slots.ts";
import { insertVerdict } from "../../src/store/verdicts.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";

const hour = DAY_MS / 24;
const now = Date.UTC(2026, 11, 5, 12);
const from = now - 7 * DAY_MS;
const hosts: ReturnType<typeof createFakePluginHost>[] = [];
afterEach(async () => { for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose(); });

function fixture() {
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId });
  hosts.push(host);
  const db = openDatabase(host.bb.storage);
  const settings = defaultSettings();
  const spend = vi.fn<InsightCostReader>(async () => ({ costs: new Map(), turns: [], partial: false }));
  const insights = createInsights(db, spend, () => settings);
  function quest(id: string, at: number | null, kind = "quest") {
    const questId = `qst_${id}` as QuestId;
    db.prepare("INSERT INTO quests (quest_id, name, title, short_name, mandate, state, kind) VALUES (?, ?, ?, ?, '', 'open', ?)")
      .run(questId, id.replaceAll("_", " "), id, id, kind);
    if (at !== null) event(questId, at, kind === "outpost" ? "outpost-started" : "quest-started");
    return questId;
  }
  const event = (questId: QuestId, at: number, kind: string, detail: Record<string, unknown> = {}) =>
    appendHistory(db, { questId, at, kind, detail });
  const read = (tab: "overview" | "spend" | "activity" = "overview", offset = 0, range: "7d" | "30d" | "90d" = "7d") =>
    insights({ tab, offset, range }, now);
  return { db, spend, settings, quest, event, read };
}

it("registers a read-only client Insights RPC", async () => {
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId });
  hosts.push(host);
  registerTavern(host.bb, TAVERN);
  const input = { tab: "overview", range: "7d", offset: 0 };
  expect(await host.harness.behavior.callRpc("insights", input))
    .toMatchObject({ collectingSince: null, overview: { completed: 0, ideas: [] } });
  await expect(host.harness.behavior.callRpc("insights", input, { experimental_caller: { kind: "plugin", pluginId: "fixture" } }))
    .rejects.toMatchObject({ code: "forbidden" });
});

it("counts verdicts on Keeper-made commits without counting unassigned makers", async () => {
  const { quest, event, db, read } = fixture();
  const id = quest("Field_report", from), other = quest("Other_report", from);
  createSlot(db, { questId: id, threadId: "thr_maker", name: "Cove" }, from);
  for (const [questId, maker, result] of [
    [id, "thr_maker", "verified"], [id, "thr_maker", "rejected"], [id, "thr_maker", "rejected"],
    [id, "thr_maker", "rejected"], [other, "thr_maker", "verified"], [id, "thr_unknown", "verified"],
  ] as const) event(questId, from + hour, "worker-report", { threadId: "thr_warden", verdict: { maker, result } });
  const view = (await read()).overview!;
  expect(view.party).toEqual([{ job: "Keeper", hires: 0, done: 0, verified: 1, rejected: 3, models: [] }]);
  expect(view.ideas).toContainEqual(expect.objectContaining({ id: "warden-rejections:Keeper", path: "settings/quests" }));
});

it("measures the recorded work chain without assuming old spend, tells or checks", async () => {
  const { quest, event, db, read } = fixture();
  const questId = quest("Checks", from - hour);
  const maker = "thr_maker", checker = "thr_checker";
  createSlot(db, { questId, threadId: maker, name: "Cove" }, from);
  insertWorker(db, { questId, threadId: checker, job: "warden", name: "Ash", family: "checker", brief: "Check", hiredByRevision: 1, hiredAt: from });
  const verdict = { questId, maker, checker, makerFamily: "maker", checkerFamily: "checker", makerConfirmed: true, tree: "a".repeat(40), evidence: "Checked" };
  insertVerdict(db, { ...verdict, id: "reject", result: "rejected", commit: "b".repeat(40), at: from + hour });
  insertVerdict(db, { ...verdict, id: "verify", result: "verified", commit: "c".repeat(40), at: from + 2 * hour, supersedes: "reject" });
  insertVerdict(db, { ...verdict, id: "another", result: "verified", commit: "d".repeat(40), at: from + 3 * hour });
  const unrelated = quest("Older_checks", from - 8 * DAY_MS);
  insertVerdict(db, { ...verdict, questId: unrelated, id: "old", result: "verified", commit: "e".repeat(40) });
  event(questId, from + hour, "worker-told", { threadId: checker, recheck: true });
  event(questId, from + hour, "handoff", { threadId: checker, via: "tell", from: ["test-report"] });
  expect((await read()).overview?.workChain).toEqual({ firstMs: 3 * hour, lastMs: 4 * hour, rounds: 1.5, reworkRate: 0.5,
    costPerStep: null, handoffShare: 0.5, rejects: [{ job: "Keeper", checked: 3, rejected: 1, rate: 1 / 3 }] });
  db.prepare("UPDATE workers SET cost_at_end = 3 WHERE thread_id = ?").run(checker);
  expect((await read()).overview?.workChain?.costPerStep).toBe(1.5);
});

it("uses half-open range boundaries, distinct endings and independent start and completion cohorts", async () => {
  const { quest, event, read } = fixture();
  const older = quest("Field_report", from - DAY_MS);
  const done = quest("Trail_report", from);
  const dropped = quest("Review_notes", from + hour);
  const retired = quest("North_watch", from - hour, "outpost");
  quest("Future", now);
  event(older, from, "quest-closed");
  event(done, from + hour, "quest-closed");
  event(done, from + 2 * hour, "quest-reopened");
  event(done, from + 3 * hour, "quest-closed");
  event(dropped, from + 4 * hour, "quest-closed", { dropped: "No longer needed" });
  event(retired, from + 5 * hour, "outpost-retired");
  expect(await read()).toMatchObject({ collectingSince: from - DAY_MS, overview: {
    started: 2, completed: 2, dropped: 1, retired: 1, closeMs: (DAY_MS + 3 * hour) / 2,
    costPerQuest: null, ended: { rows: [{ name: "North watch" }, { name: "Review notes" }, { name: "Trail report" }, { name: "Field report" }] },
  } });
  expect((await read("overview", 0, "30d")).overview?.started).toBe(3);
});

it("divides recorded open time without double counting overlapping blockers, and counts human answers by place", async () => {
  const { quest, event, db, read, settings } = fixture();
  const id = quest("Walk", from - hour);
  event(id, from - hour, "quest-paused");
  event(id, from + hour, "quest-resumed");
  event(id, from + hour, "ask-opened", { id: "card" });
  event(id, from + 2 * hour, "held-act-waiting", { id: "act", kind: "merge" });
  event(id, from + 3 * hour, "held-act-approved", { id: "act" });
  const answerAt = from + 4 * hour;
  event(id, answerAt, "ask-answered", { id: "card", answer: { by: "user", surface: "card" } });
  event(id, from + 5 * hour, "quest-closed");
  db.prepare(`INSERT INTO asks (id, quest_id, question, options, version, created_at)
    VALUES ('card', ?, 'Keep the result?', '[]', 1, ?)`).run(id, from + hour);
  for (const [surface, i] of [["slack", 1], ["thread", 2], ["timer", 3]] as const) {
    event(id, answerAt + i, "ask-answered", { id: surface, answer: { by: surface === "timer" ? "default" : "user", surface } });
  }
  const view = (await read()).overview!;
  expect(view.time).toEqual({ working: hour, waiting: 2 * hour, held: hour, paused: hour });
  expect(view).toMatchObject({ answerMs: 3 * hour, answered: 3, opened: 1 });
  expect(view.attention).toContainEqual(expect.objectContaining({ card: 1, slack: 1, thread: 1, opened: 1 }));
  expect(view.ideas.map(idea => idea.id)).toContain("raven-wait");
  settings.ravenSource = "local fixtures";
  expect((await read()).overview?.ideas).toHaveLength(0);
});

it("reports supported evidence across panels and suggests actions only from recorded signals", async () => {
  const { quest, event, db, read, spend } = fixture();
  const id = quest("Field_report", from), watch = quest("Weather_watch", from, "outpost");
  spend.mockResolvedValue({ costs: new Map([[id, 9], [watch, 1]]), turns: [], partial: false });
  event(id, from + hour, "quest-closed");
  db.prepare("UPDATE quests SET outpost_charter = ? WHERE quest_id = ?").run('{"probes":[]}', watch);
  db.prepare(`INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES ('thr_smith', ?, 'smith', 'Oak', 'gpt', 'active')`).run(id);
  event(id, from + hour, "worker-hired", { threadId: "thr_smith", job: "smith", model: "gpt-test" });
  event(watch, from + hour, "worker-round-done");
  event(watch, from + hour, "wake-fired");
  event(watch, from + hour, "keeper-check", { summary: "Water level rose." });
  db.prepare("INSERT INTO probe_results (quest_id, path, at, status, failures, summary) VALUES (?, 'check', ?, ?, 0, 'Water level')").run(watch, from + 1, "ok");
  db.prepare("INSERT INTO probe_results (quest_id, path, at, status, failures, summary) VALUES (?, 'check', ?, ?, 0, 'Water level')").run(watch, from + 2, "warn");
  for (let i = 0; i < 3; i++) {
    event(id, from + hour + i, "worker-report", { threadId: "thr_warden", verdict: { maker: "thr_smith", result: "rejected" } });
    event(id, from + hour + i, "ask-withdrawn", { id: `idle-${i}` });
    event(id, from + hour + i, "held-act-approved", { id: `act-${i}`, issuer: null });
    event(id, from + hour + i, "held-act-waiting", { id: `act-${i}`, kind: "merge" });
  }
  event(id, from + hour, "held-act-used", { id: "act-1" });
  event(id, from + hour, "held-act-expired", { id: "act-2" });
  event(id, from + hour, "held-act-declined", { id: "act-4", issuer: null });
  event(id, from + hour, "held-act-waiting", { id: "act-4", kind: "credential" });
  event(id, from + hour, "keeper-replaced", { line: "Alder took over from Birch" });
  event(id, from + hour, "keeper-replaced", { line: "Cove took over from Alder" });
  expect((await read()).overview?.ideas.map(({ id }) => id)).not.toContain("keeper-reliability");
  const keeperId = "thr_insightkeeper";
  createSlot(db, { questId: id, threadId: keeperId, name: "Cove" }, from);
  event(id, from + hour, "thread-failed", { threadId: keeperId });
  event(id, from + hour, "thread-failed", { threadId: keeperId });
  db.prepare(`INSERT INTO transcript_receipts (id, thread_id, at, label) VALUES ('settings:one', 'thr_smith', ?, 'Settings changes declined')`).run(from + hour);
  db.prepare(`INSERT INTO ravens (source, item_id, raven_id, line, facts, outcome, arrived_at, quest_id)
    VALUES ('fixture', 'item', 'abcd', 'Help with the watch', '{}', 'routed', ?, ?)`).run(from, watch);
  event(watch, from + hour, "raven-outcome", { id: "abcd", action: "route" });
  event(watch, from + hour, "raven-reply", { delivery: "sent" });
  event(watch, from + hour, "raven-reply", { delivery: "failed" });
  const view = (await read()).overview!;
  expect(view).toMatchObject({ costPerQuest: 9, keepers: { replaced: 2 }, settingsCards: { declined: 1 },
    guard: expect.arrayContaining([{ label: "Merge", held: 3, approved: 3, declined: 0, used: 1, expired: 1 }]),
    ravens: { received: 1, routed: 1, sent: 1, failed: 1, routeMs: hour },
    outposts: { rounds: 1, probes: 2, changed: 1, wakes: 1, findings: 1 },
    party: [expect.objectContaining({ job: "Smith", hires: 1, rejected: 3, models: ["gpt-test"] })],
  });
  expect(view.ideas.map(({ id }) => id)).toEqual(expect.arrayContaining(["guard-repeat", "outpost-probe", "warden-rejections:Smith", "keeper-reliability", "spend-share", "withdrawn-asks"]));
  db.prepare("UPDATE quests SET outpost_charter = ? WHERE quest_id = ?").run('{"probes":["check"]}', watch);
  db.prepare("DELETE FROM history WHERE kind = 'thread-failed' AND id = (SELECT max(id) FROM history WHERE kind = 'thread-failed')").run();
  spend.mockResolvedValue({ costs: new Map([[id, 5], [watch, 5]]), turns: [], partial: false });
  expect((await read()).overview?.ideas.map(idea => idea.id)).toEqual(["guard-repeat", "warden-rejections:Smith", "withdrawn-asks"]);
  const removeOne = db.prepare("DELETE FROM history WHERE id = (SELECT MAX(id) FROM history WHERE kind = ?)");
  for (const kind of ["held-act-approved", "worker-report", "ask-withdrawn"]) removeOne.run(kind);
  expect((await read()).overview?.ideas).toHaveLength(0);
});

it("is honest about old or missing records and keeps Activity paged and in plain words", async () => {
  const { quest, event, read, spend } = fixture();
  const empty = await read();
  expect(empty).toMatchObject({ collectingSince: null, overview: { ideas: [], closeMs: null, answerMs: null, costPerQuest: null } });
  expect(spend).not.toHaveBeenCalled();
  const id = quest("Field_report", null);
  event(id, from + 1, "quest-closed", { approval: { source: "auto-close" }, claims: { summary: 'Saved {"tool":"secret"} in thr_internal.' } });
  for (let i = 0; i < 22; i++) event(id, from + i + 2, "wake-fired");
  event(id, now, "wake-fired");
  event(id, from + 2, "ask-opened", { id: "private" });
  expect((await read()).overview).toMatchObject({ closeMs: null, costPerQuest: null, ideas: [] });
  const first = (await read("activity")).activity!;
  expect(first.rows).toHaveLength(20);
  expect(first.rows[0].at).toBe(from + 23);
  const second = (await read("activity", first.next!)).activity!;
  expect(second.next).toBeNull();
  expect(second.rows.at(-1)).toMatchObject({ label: "Quest closed automatically" });
  expect(JSON.stringify(second.rows)).not.toMatch(/secret|thr_internal/);
  expect((await read("spend")).spend).toMatchObject({ days: [], jobs: [], models: [] });
});

it("uses batched lifetime costs and keeps ranged turn figures separate, including incomplete reports", async () => {
  const { db, quest, event, settings } = fixture();
  const host = hosts.at(-1)!;
  const id = quest("Trail_report", from - 2 * hour);
  const unknown = quest("Rain_gauge", from);
  event(id, from + hour, "quest-closed");
  db.prepare("UPDATE quests SET spend_cap_usd = 8 WHERE quest_id = ?").run(id);
  for (const [questId, thread] of [[id, "thr_ash"], [unknown, "thr_birch"]]) {
    db.prepare("INSERT INTO slots (quest_id, revision) VALUES (?, 1)").run(questId);
    db.prepare("INSERT INTO slot_holders (quest_id, revision, started_at, thread_id, name) VALUES (?, 1, ?, ?, 'Ash')").run(questId, from, thread);
  }
  db.prepare(`INSERT INTO workers (thread_id, quest_id, job, name, model_family, state)
    VALUES ('thr_oak', ?, 'smith', 'Oak', 'gpt', 'active')`).run(id);
  const calls: string[] = [];
  host.harness.sdk.stub("plugins.callRpc", async ({ method, input }) => {
    calls.push(method);
    if (method === "costs") return { threads: (input as { threadIds: string[] }).threadIds.map(threadId => ({ threadId,
      cost: threadId === "thr_ash" ? 5 : threadId === "thr_oak" ? 3 : null })) };
    const thread = (input as { threadId: string }).threadId;
    return { report: { turns: thread === "thr_ash"
      ? [{ at: from - hour, cost: 2, models: ["keeper-model"] }, { at: from + hour, cost: 3, models: ["keeper-model"] }]
      : [{ at: now - hour, cost: 2, models: ["first-model", "second-model"] }] } };
  });
  const { insights } = createSpend(host.bb, db, () => settings, () => {}, () => {});
  const run = createInsights(db, insights, () => settings);
  expect((await run({ range: "7d", tab: "overview", offset: 0 }, now)).overview).toMatchObject({ costPerQuest: 8 });
  expect(calls).toEqual(["costs"]);
  expect((await run({ range: "7d", tab: "spend", offset: 0 }, now)).spend).toMatchObject({
    partial: true, days: [{ usd: 3 }, { usd: 2 }], jobs: [{ name: "Keeper", usd: 3 }, { name: "Smith", usd: 2 }],
    models: [{ name: "keeper-model", usd: 3 }, { name: "Multiple models", usd: 2 }],
    quests: { rows: [{ name: "Trail report", usd: 8, cap: 8 }, { name: "Rain gauge", usd: null, cap: 0 }] },
  });
  expect(calls).toEqual(["costs", "costs", "usage", "usage"]);
});
