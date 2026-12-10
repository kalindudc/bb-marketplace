import { createHash } from "node:crypto";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { openDatabase } from "../../src/store/db.ts";
import { MIGRATIONS } from "../../src/store/schema.ts";
import { createMemberTitles } from "../../src/server/member-titles.ts";
import { rememberMemberTitle } from "../../src/server/member-titles.ts";
import { deriveQuestName, legacyQuestName, questSlug } from "../../src/core/quest-name.ts";

it("scopes each quest-owned table to a non-null quest id", async () => {
  const { bb, harness } = createFakePluginHost();
  try {
    const db = openDatabase(bb.storage);
    const tables = db.prepare<[], { name: string; sql: string }>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      ).all();
    const notOwned = new Set(["_bb_migrations", "settings", "journal_owners", "settings_history", "settings_migrated", "settings_pending", "settings_values",
      "raven_seen", "raven_readers", "raven_pins", "notes_pin", "probe_pins", "raven_asks", "forge_pins", "forge_cursors", "forge_poll_health", "forge_poll_calls", "looked", "transcript_receipts", "deployments", "setup", "setup_threads", "setup_holds", "setup_asks",
      "decision_failure_reports", "settings_decided", "raven_notices", "member_thread_titles", "raven_owed", "status_reminders"]);
    const optionallyOwned = new Set(["journal", "ravens"]);
    expect(tables.map(({ name }) => name)).toEqual(expect.arrayContaining([
      "_bb_migrations", "asks", "guard_descendants", "held_acts", "history", "home_quest_visibility", "journal", "keeper_handoffs", "outbox", "plans",
      "quest_holds", "quest_standing", "quests", "ravens", "looked", "seen_dispatch_rows", "settings", "slot_holders", "slots",
      "thread_failures", "transcript_receipts", "typed_messages", "verdicts", "wakes", "worker_activity", "workers", "work_items", "work_deps", "done_when_evidence", "forge_cursors",
      "forge_events", "forge_item_watch", "forge_poll_health", "forge_poll_calls", "deployments", "work_deployments", "rollback_notes",
      "probe_pins", "probe_results", "member_notes", "notes_pin", "decision_failure_reports", "settings_decided", "raven_notices", "raven_owed", "report_records",
    ]));
    expect(tables.find(({ name }) => name === "setup_asks")?.sql).toMatch(/thread_id TEXT NOT NULL REFERENCES setup_threads\(thread_id\)/);
    expect(tables.find(({ name }) => name === "member_thread_titles")?.sql).toMatch(/thread_id TEXT PRIMARY KEY NOT NULL/);
    expect(tables.find(({ name }) => name === "status_reminders")?.sql).toMatch(/thread_id TEXT PRIMARY KEY NOT NULL/);
    for (const { name, sql } of tables) {
      if (notOwned.has(name)) continue;
      if (name === "report_records") {
        expect(sql, name).toMatch(/history_id INTEGER PRIMARY KEY REFERENCES history\(id\)/);
        expect(db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'reports'").pluck().get()).toMatch(/JOIN history h ON h.id = r.history_id/);
      } else if (optionallyOwned.has(name)) {
        expect(sql, name).toMatch(/\bquest_id TEXT REFERENCES quests\(quest_id\)/);
      } else {
        expect(sql, name).toMatch(/\bquest_id TEXT (?:PRIMARY KEY )?NOT NULL/);
      }
    }
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("backfills names and slugs without changing existing quest titles", async () => {
  const { bb, harness } = createFakePluginHost();
  try {
    const db = bb.storage.database();
    bb.storage.migrate(db, [...MIGRATIONS.slice(0, 31)]);
    const title = "Propose exactly two distinct title options for this guide";
    db.prepare("INSERT INTO quests (quest_id, kind, title, short_name, mandate, state) VALUES (?, ?, ?, ?, ?, 'open')")
      .run("qst_prior", "quest", title, title.toLowerCase().replaceAll(" ", "-"), title);
    openDatabase(bb.storage);
    const saved = db.prepare("SELECT title, name, short_name AS slug FROM quests WHERE quest_id = 'qst_prior'");
    expect(saved.get()).toEqual({ title, name: "Propose exactly two distinct", slug: "propose-exactly-two-distinct" });
    db.prepare("UPDATE quests SET name = 'Custom name', short_name = 'custom-name'").run();
    openDatabase(bb.storage);
    expect(saved.get()).toEqual({ title, name: "Custom name", slug: "custom-name" });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("keeps ownership only for drafts Tavern opened before the receipt fix", async () => {
  const { bb, harness } = createFakePluginHost();
  try {
    const db = bb.storage.database();
    db.function("tavern_derive_quest_name", deriveQuestName);
    db.function("tavern_quest_slug", questSlug);
    bb.storage.migrate(db, [...MIGRATIONS.slice(0, 38)]);
    const id = "qst_fixture";
    db.prepare("INSERT INTO quests (quest_id, kind, title, short_name, mandate, state) VALUES (?, 'quest', 'Fixture', 'fixture', 'Test', 'open')").run(id);
    const put = db.prepare("INSERT INTO work_items (quest_id, id, title, track, kind, forge, url, own, updated_at) VALUES (?, ?, 'Change', 'A', 'pr', 'github', ?, 1, 0)");
    const url = (n: number) => `https://github.com/example/app/pull/${n}`;
    put.run(id, "W1", url(1));
    put.run(id, "W2", url(2));
    const history = db.prepare("INSERT INTO history (quest_id, at, kind, detail) VALUES (?, 0, 'work-registered', ?)");
    history.run(id, JSON.stringify({ id: "W1", forge: "github", url: url(1), own: true, source: "forge-verification" }));
    history.run(id, JSON.stringify({ id: "W2", forge: "github", url: url(2), own: true, source: "tavern-open" }));
    openDatabase(bb.storage);
    expect(db.prepare("SELECT own FROM work_items ORDER BY id").pluck().all()).toEqual([0, 1]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("backfills each existing Keeper holder from the slot without changing the current name", async () => {
  const { bb, harness } = createFakePluginHost();
  try {
    const db = bb.storage.database();
    db.function("tavern_derive_quest_name", deriveQuestName);
    db.function("tavern_quest_slug", questSlug);
    bb.storage.migrate(db, [...MIGRATIONS.slice(0, 41)]);
    db.exec(`INSERT INTO quests (quest_id, kind, title, short_name, mandate, state)
      VALUES ('qst_fixture', 'quest', 'Fixture', 'fixture', 'Test', 'open');
      INSERT INTO slots (quest_id, name, revision) VALUES ('qst_fixture', 'Wren', 2);
      INSERT INTO slot_holders (quest_id, revision, thread_id, started_at, ended_at, reason) VALUES
        ('qst_fixture', 1, 'thr_old', 1, 2, 'Context spent'), ('qst_fixture', 2, 'thr_active', 2, NULL, NULL);`);
    openDatabase(bb.storage);
    expect(db.prepare("SELECT name FROM slot_holders ORDER BY revision").pluck().all()).toEqual(["Wren", "Wren"]);
    expect(db.prepare("PRAGMA table_info(slots)").all()).not.toContainEqual(expect.objectContaining({ name: "name" }));
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("repairs a generated outpost name and its managed title once without changing an explicit name", async () => {
  const pluginId = "tavern";
  const { bb, harness } = createFakePluginHost({ pluginId });
  try {
    const db = bb.storage.database();
    db.function("tavern_derive_quest_name", legacyQuestName);
    db.function("tavern_quest_slug", questSlug);
    bb.storage.migrate(db, [...MIGRATIONS.slice(0, 57)]);
    const goal = "Watch Rowan's open changes for the morning";
    const legacy = legacyQuestName(goal);
    const put = db.prepare("INSERT INTO quests (quest_id, state, title, name, short_name, kind, mandate) VALUES (?, 'open', ?, ?, ?, ?, ?)");
    put.run("qst_generated", goal, legacy, questSlug(legacy), "outpost", goal);
    put.run("qst_explicit", goal, legacy, questSlug(legacy), "outpost", goal);
    db.exec(`INSERT INTO slots (quest_id, revision) VALUES ('qst_generated', 1);
      INSERT INTO slot_holders (quest_id, revision, thread_id, started_at, name) VALUES ('qst_generated', 1, 'thr_holder', 1, 'Wren');`);
    const stub = makeThreadResponse({ id: "thr_holder", title: `Wren · ${legacy}`, originPluginId: pluginId });
    harness.sdk.stub("threads.get", async () => stub);
    harness.sdk.stub("threads.update", async ({ title }) => ({ ...stub, title: title ?? null }));
    rememberMemberTitle(db, "thr_holder", stub.title);
    db.prepare(`INSERT INTO asks (id, quest_id, question, options, version, effect)
      VALUES ('ask-fixture', 'qst_generated', 'Start the watch?', '[]', 1, '{"kind":"open-outpost"}')`).run();
    db.prepare("UPDATE quests SET opening_ask_id = 'ask-fixture' WHERE quest_id = 'qst_generated'").run();
    openDatabase(bb.storage);
    const result = db.prepare("SELECT name, display_number AS number FROM quests ORDER BY quest_id").all();
    expect(result).toEqual([{ name: legacy, number: 2 }, { name: "Watch Rowan's open changes", number: 1 }]);
    expect(db.prepare("SELECT json_extract(detail, '$.from') AS old, json_extract(detail, '$.source') AS source FROM history WHERE kind = 'quest-renamed'").all())
      .toEqual([{ old: legacy, source: "name-repair" }]);
    const titles = createMemberTitles(bb, db, pluginId);
    await titles.syncKeeper("qst_generated");
    expect(harness.inspection.sdk.callsTo("threads.update")).toHaveLength(1);
    expect(db.prepare("SELECT title FROM member_thread_titles WHERE thread_id = 'thr_holder'").pluck().get()).toBe("Wren · Watch Rowan's open changes");
    openDatabase(bb.storage);
    expect(db.prepare("SELECT name, display_number AS number FROM quests ORDER BY quest_id").all()).toEqual(result);
  } finally { await harness.lifecycle.dispose(); }
});

it("backfills only recent chat arrivals without a sent reply, and never retries uncertain old sends", async () => {
  const { bb, harness } = createFakePluginHost();
  try {
    const db = bb.storage.database();
    db.function("tavern_derive_quest_name", legacyQuestName);
    db.function("tavern_readable_quest_name", deriveQuestName);
    db.function("tavern_quest_slug", questSlug);
    bb.storage.migrate(db, [...MIGRATIONS.slice(0, 59)]);
    db.exec(`INSERT INTO quests (quest_id, kind, state, title, name, short_name, mandate, display_number)
      VALUES ('qst_fixture', 'quest', 'open', 'Check the fixture', 'Check the fixture', 'check-the-fixture', 'Check the fixture', 1)`);
    const at = Date.now();
    const insert = db.prepare(`INSERT INTO ravens (source, item_id, raven_id, arrived_at, line, facts)
      VALUES ('fixture', ?, ?, ?, 'Check', ?)`);
    const history = db.prepare("INSERT INTO history (quest_id, at, kind, detail) VALUES ('qst_fixture', ?, 'raven-reply', ?)");
    for (const [id, delivery] of [["x7y2", "failed"], ["x7y3", "sent"], ["x7y4", "unconfirmed"], ["x7y5", "attempted"],
      ["x7y6", null], ["x7y7", null], ["x7y8", null]] as const) {
      insert.run(id, id, id === "x7y6" ? at - 25 * 3_600_000 : at - 1000, JSON.stringify({
        origin: id === "x7y8" ? "CLI" : "reader",
        thread: id === "x7y7" ? null : "https://chat.example/notes/42",
      }));
      if (delivery) history.run(at, JSON.stringify({ id, delivery }));
    }
    openDatabase(bb.storage);
    openDatabase(bb.storage);
    expect(db.prepare("SELECT raven_id AS id, backfilled, failed_at IS NOT NULL AS uncertain FROM raven_owed ORDER BY id").all())
      .toEqual([{ id: "x7y2", backfilled: 1, uncertain: 0 }, { id: "x7y4", backfilled: 1, uncertain: 1 },
        { id: "x7y5", backfilled: 1, uncertain: 1 }]);
  } finally { await harness.lifecycle.dispose(); }
});

it("keeps the initial migration hashes as an append-only prefix", () => {
  expect(MIGRATIONS.slice(0, 13).map((sql) => createHash("sha256").update(sql).digest("hex")))
    .toMatchSnapshot();
});
