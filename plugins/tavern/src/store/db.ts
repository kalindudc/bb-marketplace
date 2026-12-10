import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { deriveQuestName, legacyQuestName, questSlug } from "../core/quest-name.ts";
import { MIGRATIONS } from "./schema.ts";

type Storage = BbPluginApi["storage"];
export type Database = ReturnType<Storage["database"]>;

export function openDatabase(storage: Storage): Database {
  const db = storage.database();
  const oldTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'questlog_history'").get();
  if (oldTable) {
    throw new Error("Tavern 0.4.0 database found. Back up and move data.db and its WAL/SHM files before starting Tavern 0.5.0.");
  }
  db.pragma("foreign_keys = ON");
  // Leave room for status history in the working database, including the write-ahead log.
  db.pragma("wal_autocheckpoint = 850");
  db.function("tavern_derive_quest_name", legacyQuestName);
  db.function("tavern_readable_quest_name", deriveQuestName);
  db.function("tavern_quest_slug", questSlug);
  storage.migrate(db, [...MIGRATIONS]);
  return db;
}
