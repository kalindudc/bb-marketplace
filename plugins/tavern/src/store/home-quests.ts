import type { QuestId, ThreadId } from "../core/ids.ts";
import { LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import type { Database } from "./db.ts";

const externalStarts = `h.kind IN ('quest-started', 'quest-adopted')
  AND json_extract(h.detail, '$.startedBy') IS NULL AND q.kind = 'quest'`;
const visibility = (column: "seen_through" | "noted_through") =>
  `COALESCE((SELECT ${column} FROM home_quest_visibility WHERE quest_id = @home), 0)`;

export function homeQuestStanding(db: Database, home: QuestId) {
  const counts = db.prepare<[], { unpaused: number; paused: number }>(`
    SELECT COUNT(*) - COUNT(h.quest_id) AS unpaused, COUNT(h.quest_id) AS paused
    FROM quests q LEFT JOIN quest_holds h USING (quest_id)
    WHERE q.kind = 'quest' AND q.state = 'open'
  `).get()!;
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'outbox.paused'").get()) {
    counts.paused += counts.unpaused;
    counts.unpaused = 0;
  }
  const started = db.prepare<{ home: QuestId; limit: number }, { questId: QuestId; name: string; keeper: string; threadId: ThreadId }>(`
    SELECT q.quest_id AS questId, q.name, s.name AS keeper, holder.thread_id AS threadId
    FROM history h JOIN quests q USING (quest_id) JOIN slots s USING (quest_id)
    JOIN slot_holders holder ON holder.quest_id = q.quest_id AND holder.ended_at IS NULL
    WHERE h.id > ${visibility("seen_through")} AND ${externalStarts}
    ORDER BY h.id DESC LIMIT @limit
  `).all({ home, limit: LEDGER_PAGE_SIZE });
  return { ...counts, started };
}

export function currentHistoryEnd(db: Database) {
  return db.prepare<[], number>("SELECT COALESCE(MAX(id), 0) FROM history").pluck().get()!;
}

export function unnotedQuestStarts(db: Database, home: QuestId) {
  return db.prepare<{ home: QuestId }, { count: number; through: number }>(`
    SELECT COUNT(*) AS count, COALESCE(MAX(h.id), 0) AS through FROM history h JOIN quests q USING (quest_id)
    WHERE h.id > MAX(${visibility("seen_through")}, ${visibility("noted_through")}) AND ${externalStarts}
  `).get({ home })!;
}

export function markHomeQuestStarts(db: Database, home: QuestId, column: "seen_through" | "noted_through", through: number) {
  db.prepare(`INSERT INTO home_quest_visibility (quest_id, ${column}) VALUES (?, ?)
    ON CONFLICT (quest_id) DO UPDATE SET ${column} = MAX(home_quest_visibility.${column}, excluded.${column})`).run(home, through);
}
