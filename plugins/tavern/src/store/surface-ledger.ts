import { LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";
import type { DecisionRow, LedgerFilter, LedgerRow } from "../core/surfaces-rpc.ts";

const records = `WITH records AS (
  SELECT a.id, a.id AS askId, a.asker_thread_id AS threadId, a.question,
    COALESCE(a.withdrawn_reason, json_extract(a.answer, '$.text'),
      CASE WHEN h.state = 'expired' THEN 'Exact act expired' END) AS result,
    COALESCE(h.target, '') || ' ' || COALESCE(a.why, '') || ' ' || COALESCE(json_extract(a.answer, '$.note'), '') AS extra,
    CASE WHEN a.withdrawn_reason IS NOT NULL OR h.state = 'expired' AND a.answer IS NULL THEN 'withdrawn'
      WHEN a.answer IS NOT NULL THEN 'answered'
      WHEN q.state = 'open' AND q.retired_at IS NULL AND (a.held_act_id IS NULL OR h.state IN ('waiting', 'escalated')) THEN 'open'
      ELSE 'withdrawn' END AS status,
    COALESCE(json_extract(a.answer, '$.at'),
      (SELECT h.at FROM history h WHERE a.withdrawn_reason IS NOT NULL AND h.quest_id = a.quest_id AND h.kind = 'ask-withdrawn'
        AND json_extract(h.detail, '$.id') = a.id ORDER BY h.id DESC LIMIT 1), a.created_at) AS at,
    json_extract(a.answer, '$.by') AS by, json_extract(a.answer, '$.surface') AS surface,
    COALESCE(json_extract(a.answer, '$.note'), a.effect_failure) AS note, h.target AS target
  FROM asks a JOIN quests q ON q.quest_id = a.quest_id LEFT JOIN held_acts h ON h.id = a.held_act_id
  WHERE a.quest_id = @questId
  UNION ALL
  SELECT 'decision-' || h.id, NULL, COALESCE(json_extract(h.detail, '$.issuer'), json_extract(h.detail, '$.sourceThreadId')),
    CASE h.kind WHEN 'held-act-approved' THEN 'Approved: ' WHEN 'held-act-declined' THEN 'Declined: ' ELSE 'Refused: ' END || held.target,
    COALESCE(json_extract(h.detail, '$.reason'), json_extract(h.detail, '$.check')), held.kind, 'alone', h.at,
    CASE WHEN h.kind = 'held-act-refused-at-use' THEN 'tavern'
      WHEN json_type(h.detail, '$.issuer') = 'text' AND json_type(h.detail, '$.rowId') IS NULL THEN 'keeper' ELSE 'user' END,
    CASE WHEN json_type(h.detail, '$.rowId') IS NOT NULL THEN 'thread' ELSE 'card' END, NULL, NULL
  FROM history h JOIN held_acts held ON held.id = json_extract(h.detail, '$.id')
  WHERE h.quest_id = @questId AND h.kind IN ('held-act-approved', 'held-act-declined', 'held-act-refused-at-use')
    AND (h.kind = 'held-act-refused-at-use' OR NOT EXISTS (
      SELECT 1 FROM asks a WHERE a.quest_id = h.quest_id AND a.held_act_id = held.id
        AND json_extract(a.answer, '$.at') = h.at))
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

export function settledDecisions(db: Database, questId: QuestId, offset: number) {
  const rows = db.prepare<[{ questId: QuestId; offset: number; size: number }], DecisionRow & { target: string | null }>(`
    ${records} SELECT id, threadId, question, result, status, at, by, surface, note, target FROM records
    WHERE status <> 'open' ORDER BY at DESC, id DESC LIMIT @size OFFSET @offset
  `).all({ questId, offset, size: LEDGER_PAGE_SIZE + 1 });
  const { all, open } = ledgerCounts(db, questId);
  return { rows: rows.slice(0, LEDGER_PAGE_SIZE), count: all - open,
    next: rows.length > LEDGER_PAGE_SIZE ? offset + LEDGER_PAGE_SIZE : null };
}

export function exactLedgerRecord(db: Database, questId: QuestId, anchor: string) {
  return db.prepare<[{ questId: QuestId; anchor: string }], LedgerRow>(`
    ${records} SELECT id, askId, threadId, question, result, status, at FROM records WHERE askId = @anchor
  `).get({ questId, anchor }) ?? null;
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
