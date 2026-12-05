import { LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import { SINCE_FIRST_PAGE } from "../core/since.ts";
import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";

type Boundary = { through: number; at: number | null };
const scope = (questId?: QuestId) => questId ?? "room";
const absent: Boundary = { through: 0, at: null };

const where = `h.id > @since AND h.id <= @through AND (@questId IS NULL OR h.quest_id = @questId)
  AND (h.kind IN ('quest-closed', 'thread-failed', 'delivery-failed', 'raven', 'raven-outcome', 'plan-changed',
      'keeper-replaced', 'quest-started', 'outpost-started')
    OR h.kind = 'worker-report' AND json_type(h.detail, '$.verdict') = 'object'
    OR h.kind IN ('held-act-approved', 'held-act-declined') AND json_type(h.detail, '$.issuer') = 'text' AND json_type(h.detail, '$.rowId') IS NULL
    OR h.kind = 'ask-answered' AND json_extract(h.detail, '$.answer.surface') IN ('slack', 'thread', 'timer'))`;

type Event = { id: number; at: number; questId: QuestId; kind: string; detail: string; title: string;
  question: string | null; act: string | null; link: string | null; ravenText: string | null };

export function sinceHistory(db: Database, questId?: QuestId, snapshot?: number, offset = 0) {
  const boundary = db.prepare<[string], Boundary>("SELECT through, at FROM looked WHERE scope = ?").get(scope(questId)) ?? absent;
  const latest = db.prepare<[], number>("SELECT COALESCE(MAX(id), 0) FROM history").pluck().get()!;
  const through = Math.min(snapshot ?? latest, latest);
  const bounds = { questId: questId ?? null, through, since: boundary.through };
  const count = db.prepare<[typeof bounds], number>(`SELECT COUNT(*) FROM history h WHERE ${where}`).pluck().get(bounds)!;
  const size = offset === 0 ? SINCE_FIRST_PAGE : LEDGER_PAGE_SIZE;
  const rows = db.prepare<[typeof bounds & { size: number; offset: number }], Event>(`
    SELECT h.id, h.at, h.quest_id AS questId, h.kind, h.detail, q.name AS title,
      a.question, held.target AS act, json_extract(r.facts, '$.link') AS link, r.line AS ravenText
    FROM history h JOIN quests q ON q.quest_id = h.quest_id
    LEFT JOIN asks a ON a.id = json_extract(h.detail, '$.askId')
    LEFT JOIN held_acts held ON held.id = json_extract(h.detail, '$.id') AND h.kind LIKE 'held-act-%'
    LEFT JOIN ravens r ON r.raven_id = json_extract(h.detail, '$.id') AND h.kind IN ('raven', 'raven-outcome')
    WHERE ${where} ORDER BY h.at DESC, h.id DESC LIMIT @size OFFSET @offset
  `).all({ ...bounds, size, offset });
  return { at: boundary.at, through, count, next: offset + size < count ? offset + size : null, rows };
}

export function markLooked(db: Database, questId: QuestId | undefined, through: number, now: number) {
  db.prepare(`INSERT INTO looked (scope, through, at)
    VALUES (?, MIN(?, (SELECT COALESCE(MAX(id), 0) FROM history)), ?)
    ON CONFLICT(scope) DO UPDATE SET through = excluded.through, at = excluded.at
    WHERE excluded.through > looked.through`).run(scope(questId), through, now);
}
