import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";

export function setGlobalPause(db: Database, paused: boolean): void {
  if (paused) db.prepare("INSERT INTO settings VALUES ('outbox.paused', 'true') ON CONFLICT (key) DO NOTHING").run();
  else db.prepare("DELETE FROM settings WHERE key = 'outbox.paused'").run();
}

export function setQuestHold(db: Database, questId: QuestId, held: boolean): void {
  if (held) db.prepare("INSERT INTO quest_holds (quest_id) VALUES (?) ON CONFLICT (quest_id) DO NOTHING").run(questId);
  else db.prepare("DELETE FROM quest_holds WHERE quest_id = ?").run(questId);
}

export function deliveryHeld(db: Database, questId: QuestId): boolean {
  return db.prepare(`
    SELECT 1 FROM settings WHERE key = 'outbox.paused'
    UNION ALL SELECT 1 FROM quest_holds WHERE quest_id = ?
    LIMIT 1
  `).get(questId) !== undefined;
}
