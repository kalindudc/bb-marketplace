import { LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";
import type { LedgerFilter, LedgerRow } from "../core/surfaces-rpc.ts";

const records = `WITH records AS (
  SELECT a.id, a.id AS askId, a.asker_thread_id AS threadId, a.question,
    COALESCE(a.withdrawn_reason, json_extract(a.answer, '$.text'),
      CASE WHEN h.state = 'expired' THEN 'Exact act expired' END) AS result,
    COALESCE(h.target, '') || ' ' || COALESCE(a.why, '') || ' ' || COALESCE(json_extract(a.answer, '$.note'), '') AS extra,
    CASE WHEN a.withdrawn_reason IS NOT NULL OR h.state = 'expired' AND a.answer IS NULL THEN 'withdrawn'
      WHEN a.answer IS NOT NULL THEN 'answered'
      WHEN q.state = 'open' AND q.retired_at IS NULL AND (a.held_act_id IS NULL OR h.state IN ('waiting', 'escalated')) THEN 'open'
      ELSE 'withdrawn' END AS status,
    COALESCE(json_extract(a.answer, '$.at'), a.created_at) AS at
  FROM asks a JOIN quests q ON q.quest_id = a.quest_id LEFT JOIN held_acts h ON h.id = a.held_act_id
  WHERE a.quest_id = @questId
  UNION ALL
  SELECT 'decision-' || h.id, NULL, json_extract(h.detail, '$.issuer'),
    CASE h.kind WHEN 'held-act-approved' THEN 'Approved: ' ELSE 'Declined: ' END || held.target,
    json_extract(h.detail, '$.check'), held.kind, 'alone', h.at
  FROM history h JOIN held_acts held ON held.id = json_extract(h.detail, '$.id')
  WHERE h.quest_id = @questId AND h.kind IN ('held-act-approved', 'held-act-declined')
    AND json_type(h.detail, '$.issuer') = 'text' AND json_type(h.detail, '$.rowId') IS NULL
)`;

export function ledgerCounts(db: Database, questId: QuestId) {
  const counts = { all: 0, open: 0, answered: 0, alone: 0, withdrawn: 0 };
  for (const { status, count } of db.prepare<[{ questId: QuestId }], { status: LedgerRow["status"]; count: number }>(
    `${records} SELECT status, COUNT(*) AS count FROM records GROUP BY status`,
  ).all({ questId })) {
    counts[status] = count;
    counts.all += count;
  }
  return counts;
}

export function searchLedger(db: Database, questId: QuestId, filter: LedgerFilter, query: string, offset: number) {
  const rows = db.prepare<[{ questId: QuestId; filter: string; query: string; offset: number; size: number }], LedgerRow>(
    `${records} SELECT id, askId, threadId, question, result, status, at FROM records
    WHERE (@filter = 'all' OR status = @filter)
      AND instr(lower(question || ' ' || COALESCE(result, '') || ' ' || extra || ' ' || id), lower(@query)) > 0
    ORDER BY at DESC, id DESC LIMIT @size OFFSET @offset`,
  ).all({ questId, filter, query, offset, size: LEDGER_PAGE_SIZE + 1 });
  return { rows: rows.slice(0, LEDGER_PAGE_SIZE), counts: ledgerCounts(db, questId),
    next: rows.length > LEDGER_PAGE_SIZE ? offset + LEDGER_PAGE_SIZE : null };
}
