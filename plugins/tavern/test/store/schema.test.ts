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
      "raven_seen", "raven_readers", "raven_pins", "raven_asks", "forge_pins"]);
    const optionallyOwned = new Set(["journal", "ravens"]);
    expect(tables.map(({ name }) => name)).toEqual(expect.arrayContaining([
      "_bb_migrations", "asks", "guard_descendants", "held_acts", "history", "journal", "keeper_handoffs", "outbox", "plans",
      "quest_holds", "quests", "ravens", "seen_dispatch_rows", "settings", "slot_holders", "slots",
      "thread_failures", "typed_messages", "verdicts", "worker_activity", "workers",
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

it("keeps the initial migration hashes as an append-only prefix", () => {
  expect(MIGRATIONS.slice(0, 13).map((sql) => createHash("sha256").update(sql).digest("hex")))
    .toMatchSnapshot();
});
