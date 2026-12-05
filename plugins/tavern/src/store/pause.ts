import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";
import { appendHistory } from "./history.ts";

export function setGlobalPause(db: Database, paused: boolean, since = Date.now()): void {
  if (paused) db.prepare("INSERT INTO settings VALUES ('outbox.paused', ?) ON CONFLICT (key) DO NOTHING").run(String(since));
  else db.prepare("DELETE FROM settings WHERE key = 'outbox.paused'").run();
}

export function setQuestHold(db: Database, questId: QuestId, held: boolean, since = Date.now()): void {
  db.transaction(() => {
    const result = held
      ? db.prepare("INSERT INTO quest_holds (quest_id, since) VALUES (?, ?) ON CONFLICT (quest_id) DO NOTHING").run(questId, since)
      : db.prepare("DELETE FROM quest_holds WHERE quest_id = ?").run(questId);
    if (result.changes) appendHistory(db, { questId, at: since, kind: held ? "quest-paused" : "quest-resumed", detail: {} });
  }).immediate();
}

export type Hold = { since: number | null };

export function readGlobalPause(db: Database): Hold | null {
  const row = db.prepare<[], { value: string }>("SELECT value FROM settings WHERE key = 'outbox.paused'").get();
  return row ? { since: row.value === "true" ? null : Number(row.value) } : null;
}

export function readQuestHold(db: Database, questId: QuestId): Hold | null {
  return db.prepare<[QuestId], Hold>("SELECT since FROM quest_holds WHERE quest_id = ?").get(questId) ?? null;
}

export function deliveryHeld(db: Database, questId: QuestId): boolean {
  return db.prepare(`
    SELECT 1 FROM settings WHERE key = 'outbox.paused'
    UNION ALL SELECT 1 FROM quest_holds WHERE quest_id = ?
    LIMIT 1
  `).get(questId) !== undefined;
}
