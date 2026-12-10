import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import type { ForgeEvent } from "../../src/core/forge-events.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { intake } from "../../src/server/forges/intake.ts";
import { liveStanding } from "../../src/server/live-standing.ts";
import { createQuestService } from "../../src/server/quests.ts";
import { createQuestRecord } from "../../src/server/quest-record.ts";
import { expectPlainWords } from "../fixtures/plain-words.ts";
import { openDatabase } from "../../src/store/db.ts";
import { watchedItem } from "../../src/store/forge-events.ts";
import { appendHistory, readHistory } from "../../src/store/history.ts";
import { createJournalStore } from "../../src/store/journal.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker } from "../../src/store/workers.ts";

const hour = 60 * 60_000;
const change = "https://example.com/sample/app/pull/1";
const head = "a".repeat(40);

function forgeFixture(db: ReturnType<typeof openDatabase>, questId: ReturnType<typeof setup>["questId"]) {
  for (const [id, url] of [["patch", change], ["other", change.replace(/1$/, "2")]]) db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, state, forge, url, updated_at)
    VALUES (?, ?, 'pr', 'Sample change', 'main', 'in-review', 'fixture', ?, 0)`).run(questId, id, url);
  let sequence = 0;
  const deliver = (at: number, event: Partial<ForgeEvent>, item = "patch") => {
    const id = String(++sequence);
    const watched = watchedItem(db, questId, item)!;
    intake(db, watched, { events: [{
      v: 1, id, actor: "Reviewer", at: new Date(at).toISOString(), change: watched.url, ...event,
    } as ForgeEvent], cursor: id }, false, at, { ...defaultSettings(), forgeFoldSeconds: 5 }, () => at + 60_000);
  };
  return { deliver, checks: (at: number, item = "patch", sha: string | null = head) => deliver(at, {
    kind: "check", state: "success", check: `check-${sequence}`, head: sha ?? undefined,
  }, item), history: () => readHistory(db, questId, 40).filter(row => row.kind === "forge-event") };
}

const keeper = "thr_standing_keeper";

async function withQuest(run: (fixture: ReturnType<typeof setup>) => Promise<void>) {
  const fixture = setup();
  try { await run(fixture); }
  finally { await fixture.host.harness.lifecycle.dispose(); }
}

function setup() {
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const { bb, harness } = host;
  const db = openDatabase(bb.storage);
  let at = hour;
  const now = () => at;
  const thread = makeThreadResponse({ id: keeper, updatedAt: at, status: "idle", runtime: { displayStatus: "idle" } });
  harness.sdk.stub("threads.get", async () => thread);
  harness.sdk.stub("threads.list", async () => [thread]);
  const journal = createJournalStore(db, () => {});
  journal.add(keeper, { text: "Wait for approval" });
  journal.add(keeper, { text: "Verify after merge" });
  const { questId } = createQuest(db, { kind: "quest", title: "Ingress scaling overrides", mandate: "Verify a scaling override",
    keeper: { threadId: keeper, name: "Thistle" } }, at);
  const quests = createQuestService(bb, db, TAVERN, journal, defaultSettings, {
    routed: async () => {}, result: async () => {},
  }, now);
  const sweep = async () => { await quests.sweepStanding(); return (await quests.standing(questId))[0]; };
  const changes = () => readHistory(db, questId, 40).filter(({ kind }) => kind === "standing-changed");
  return { host, db, journal, questId, now, quests, sweep, changes, advance: (ms: number) => { at += ms; } };
}

it("counts repeated check observations on the same item and head inside one fixed window", () => withQuest(async ({ db, questId, now }) => {
  const { checks, history } = forgeFixture(db, questId);
  checks(now());
  checks(now() + 1, "other");
  checks(now() + 2);
  checks(now() + 4_999);
  checks(now() + 5_001); // Outside the first observation's window, not the last one's.
  checks(now() + 5_002, "patch", "b".repeat(40));
  checks(now() + 5_003);
  checks(now() + 5_004, "patch", null);
  checks(now() + 5_005, "patch", null);
  expect(history().map(row => [row.detail.id, row.detail.count ?? 1])).toEqual([
    ["patch", 1], ["patch", 1], ["patch", 1], ["patch", 1], ["patch", 1], ["other", 1], ["patch", 3],
  ]);
  expect(db.prepare("SELECT count(*) FROM forge_events").pluck().get()).toBe(9);
  expect(createQuestRecord(db).history(questId, undefined, 0).rows).toContainEqual(expect.objectContaining({
    label: "Check passed", count: 3, text: "Sample change",
  }));
}));

it("does not combine state transitions or fold across a state change", () => withQuest(async ({ db, questId, now }) => {
  const { checks, deliver, history } = forgeFixture(db, questId);
  checks(now());
  deliver(now() + 1, { kind: "state", state: "draft", head });
  deliver(now() + 2, { kind: "state", state: "draft", head });
  checks(now() + 3);
  deliver(now() + 4, { kind: "comment", text: "Read the test result.", head });
  deliver(now() + 5, { kind: "comment", text: "Check the replay too.", head });
  checks(now() + 6);
  appendHistory(db, { questId, at: now() + 7, kind: "work-state", detail: { id: "patch", to: "in-review" } });
  checks(now() + 8);
  expect(history().map(row => [row.detail.event, row.detail.count ?? 1])).toEqual([
    ["check-success", 1], ["check-success", 1], ["comment", 1], ["comment", 1],
    ["check-success", 1], ["state-draft", 1], ["state-draft", 1], ["check-success", 1],
  ]);
}));

it("starts a new fold when a forge snapshot reports a state change later in the same page", () => withQuest(async ({ db, questId, now }) => {
  const { checks, history } = forgeFixture(db, questId);
  checks(now());
  const item = watchedItem(db, questId, "patch")!;
  const at = now() + 1;
  const observation = { v: 1 as const, actor: "", change: item.url, at: new Date(at).toISOString(), head };
  const events: ForgeEvent[] = [
    { ...observation, id: "new-state", kind: "state", state: "draft" },
    { ...observation, id: "check-a", kind: "check", state: "success", check: "A" },
    { ...observation, id: "check-b", kind: "check", state: "success", check: "B" },
  ];
  intake(db, item, { events, cursor: "new-state-page" }, true, at, defaultSettings(), () => at + 60_000);
  expect(history().map(row => [row.detail.event, row.detail.count ?? 1])).toEqual([
    ["state-draft", 1], ["check-success", 2], ["check-success", 1],
  ]);
}));

it("records a baseline, then one History row per state change and none for a growing idle reason", () => withQuest(async ({
  db, journal, questId, now, quests, sweep, changes, advance, host,
}) => {
  expect(await sweep()).toMatchObject({ state: "On track", changedAt: now() });
  expect(changes()).toHaveLength(0);

  advance(hour);
  const blockedAt = now();
  expect(await sweep()).toMatchObject({ state: "Blocked", reason: "No activity for 1 h, with 2 open steps", changedAt: blockedAt });
  expect(changes()).toMatchObject([{ at: blockedAt, detail: { from: "On track", state: "Blocked",
    reason: "No activity for 1 h, with 2 open steps", label: "Blocked" } }]);
  advance(12 * 60_000);
  const standing = { state: "Blocked", reason: "No activity for 1 h 12 min, with 2 open steps", changedAt: blockedAt };
  expect(await sweep()).toMatchObject(standing);
  expect(changes()).toHaveLength(1);
  expect(JSON.parse(await quests.ledger(keeper, "standing", 0))).toMatchObject({ section: "standing", ...standing });
  const live = liveStanding(db, journal, TAVERN, host.bb.server.experimental_dataDir, quests.standingFor, now);
  expect(await live(keeper)).toContain("Standing: Blocked: No activity for 1 h 12 min, with 2 open steps");
  const history = JSON.parse(await quests.ledger(keeper, "history", 0));
  expect(history.items).toContainEqual(expect.objectContaining({ kind: "standing-changed", detail: expect.objectContaining({
    label: "Blocked", reason: "No activity for 1 h, with 2 open steps",
  }) }));

  insertWorker(db, { questId, threadId: "thr_barbet", name: "Barbet", family: "fixture", job: "smith", brief: "Check the fix" });
  appendHistory(db, { questId, at: now(), kind: "worker-report", detail: { threadId: "thr_barbet", status: "done" } });
  expect(await sweep()).toMatchObject({ state: "On track", reason: "Barbet reported", changedAt: now() });
  expect(changes()).toMatchObject([{ detail: { label: "Back on track", reason: "Barbet reported" } }, {}]);
  const visible = createQuestRecord(db).history(questId, undefined, 0).rows.filter(({ label }) => label === "Back on track" || label === "Blocked");
  expect(visible).toMatchObject([
    { label: "Back on track", text: "Barbet reported" },
    { label: "Blocked", text: "No activity for 1 h, with 2 open steps" },
  ]);
  expectPlainWords(visible.flatMap(({ label, text }) => [label, text]));

  db.prepare("UPDATE quests SET state = 'closed' WHERE quest_id = ?").run(questId);
  expect(await sweep()).toMatchObject({ state: "Done", reason: "Quest closed", changedAt: now() });
  await sweep();
  expect(changes()).toHaveLength(3);
}));

it("keeps the idle scaling quest on track during review and after a forge event, then records requested changes", () => withQuest(async ({
  db, questId, now, sweep, changes, advance,
}) => {
  const change = "https://example.com/infra/control-plane/pull/12301";
  db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, state, forge, url, updated_at)
    VALUES (?, 'patch', 'pr', 'Ingress scaling', 'main', 'in-review', 'fixture', ?, ?)`).run(questId, change, now());
  const first = await sweep();
  advance(3 * hour);
  expect(await sweep()).toMatchObject({ state: "On track", reason: "Waiting on review of infra/control-plane#12301 (3 h)", changedAt: first.changedAt });
  const deliver = (event: Pick<ForgeEvent, "kind" | "state"> & { check?: string }) => {
    const id = String(now());
    intake(db, watchedItem(db, questId, "patch")!, { events: [{
      v: 1, id, actor: "Reviewer", at: new Date(now()).toISOString(), change, ...event,
    } as ForgeEvent], cursor: id }, false, now(), defaultSettings(), () => now() + 60_000);
  };
  deliver({ kind: "comment" });
  expect(await sweep()).toMatchObject({ state: "On track", reason: "Waiting on review of infra/control-plane#12301 (3 h)" });
  expect(changes()).toHaveLength(0);

  advance(1);
  deliver({ kind: "check", state: "pending", check: "Build" });
  expect(await sweep()).toMatchObject({ state: "On track", reason: "Waiting on checks for infra/control-plane#12301" });
  advance(1);
  deliver({ kind: "check", state: "success", check: "Build" });
  expect(await sweep()).toMatchObject({ state: "On track", reason: "Waiting on review of infra/control-plane#12301 (3 h)" });
  expect(changes()).toHaveLength(0);

  advance(1);
  deliver({ kind: "review", state: "changes-requested" });
  expect(await sweep()).toMatchObject({ state: "Blocked", reason: "Changes requested on infra/control-plane#12301", changedAt: now() });
  expect(changes()).toHaveLength(1);
}));
