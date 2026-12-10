import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "./db.ts";

export type ReportRow = {
  id: string; threadId: ThreadId; at: number; status: "done" | "blocked" | "question";
  summary: string; evidence: string | null; verdictId: string | null;
};

export const reportColumns = `r.id, r.thread_id AS threadId, r.at, r.status, r.summary, r.evidence, r.verdict_id AS verdictId`;

export function reportAt(db: Database, historyId: number) {
  return db.prepare<[number], ReportRow & { result: string | null }>(`SELECT ${reportColumns}, v.result
    FROM reports r LEFT JOIN verdicts v ON v.id = r.verdict_id WHERE r.history_id = ?`).get(historyId);
}

export function handoffReports(db: Database, questId: QuestId, from: readonly string[]) {
  if (!from.length) return [];
  const reports = db.prepare<[string, QuestId], ReportRow>(`SELECT ${reportColumns} FROM json_each(?) f
    JOIN report_records payload ON payload.id = unhex(f.value, '-') JOIN reports r ON r.history_id = payload.history_id
    WHERE r.quest_id = ? ORDER BY f.key`).all(JSON.stringify(from), questId);
  if (reports.length !== from.length) throw new Error("Choose report IDs from this quest's ledger.");
  return reports;
}

export function workerHandoffs(db: Database, questId: QuestId, threadId: ThreadId) {
  return db.prepare<[QuestId, ThreadId], ReportRow>(`SELECT ${reportColumns} FROM history h
    JOIN json_each(h.detail, '$.from') f JOIN report_records payload ON payload.id = unhex(f.value, '-')
    JOIN reports r ON r.history_id = payload.history_id AND r.quest_id = h.quest_id
    WHERE h.quest_id = ? AND h.kind = 'handoff' AND json_extract(h.detail, '$.threadId') = ?
    GROUP BY r.id ORDER BY MIN(h.id), r.history_id`).all(questId, threadId);
}
