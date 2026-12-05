import { createHash } from "node:crypto";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { openDatabase } from "../../src/store/db.ts";
import { MIGRATIONS } from "../../src/store/schema.ts";

it("scopes each quest-owned table to a non-null quest id", async () => {
  const { bb, harness } = createFakePluginHost();
  try {
    const tables = openDatabase(bb.storage)
      .prepare<[], { name: string; sql: string }>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      ).all();
    const notOwned = new Set(["_bb_migrations", "settings", "journal_owners", "settings_history", "settings_migrated", "settings_pending", "settings_values",
      "raven_seen", "raven_readers", "raven_pins", "raven_asks", "forge_pins", "forge_cursors", "forge_poll_health", "forge_poll_calls", "looked", "transcript_receipts"]);
    const optionallyOwned = new Set(["journal", "ravens"]);
    expect(tables.map(({ name }) => name)).toEqual(expect.arrayContaining([
      "_bb_migrations", "asks", "guard_descendants", "held_acts", "history", "home_quest_visibility", "journal", "keeper_handoffs", "outbox", "plans",
      "quest_holds", "quests", "ravens", "looked", "seen_dispatch_rows", "settings", "slot_holders", "slots",
      "thread_failures", "transcript_receipts", "typed_messages", "verdicts", "wakes", "worker_activity", "workers", "work_items", "work_deps", "done_when_evidence", "forge_cursors",
      "forge_events", "forge_item_watch", "forge_poll_health", "forge_poll_calls",
    ]));
    for (const { name, sql } of tables) {
      if (notOwned.has(name)) continue;
      if (optionallyOwned.has(name)) {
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

it("keeps the initial migration hashes as an append-only prefix", () => {
  expect(MIGRATIONS.slice(0, 13).map((sql) => createHash("sha256").update(sql).digest("hex")))
    .toMatchSnapshot();
});
