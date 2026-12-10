import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "./db.ts";

export type Wake = {
  id: string;
  questId: QuestId;
  threadId?: ThreadId;
  kind: string;
  event: string;
  notBefore?: number;
  foldKey?: string;
  foldMs?: number;
  forgeReviewer?: string;
};

type Delivery = {
  id: string;
  kind: string;
  questId: QuestId;
  threadId: ThreadId | null;
  foldKey: string | null;
  event: string;
  notBefore: number;
  state: "pending" | "held" | "folded" | "sent" | "failed" | "cancelled";
  attempts: number;
};

export function enqueueWake(db: Database, wake: Wake, now: number): boolean {
  const { id, questId, kind, event } = wake;
  const threadId = wake.threadId ?? null;
  const foldKey = wake.foldMs === undefined ? null : wake.foldKey ?? kind;
  const foldUntil = wake.foldMs === undefined ? null : now + wake.foldMs;
  const notBefore = Math.max(wake.notBefore ?? now, foldUntil ?? now);
  return db.transaction(() => {
    const batch = foldKey === null ? undefined : db.prepare<
      [QuestId, string | null, string, string, number], { id: string }
    >(`
      SELECT id FROM outbox WHERE quest_id = ? AND target_thread_id IS ? AND kind = ?
      AND fold_key = ? AND fold_until > ? AND state = 'pending' AND attempts = 0
      ORDER BY rowid LIMIT 1
    `).get(questId, threadId, kind, foldKey, now);
    const inserted = db.prepare(`
      INSERT INTO outbox (id, quest_id, target_thread_id, kind, payload, not_before, fold_key, state, fold_until, fold_parent_id, forge_reviewer)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING
    `).run(id, questId, threadId, kind, batch ? "" : event, notBefore, foldKey, batch ? "folded" : "pending", foldUntil,
      batch?.id ?? null, wake.forgeReviewer ?? null);
    if (!inserted.changes) return false;
    if (batch) {
      db.prepare("UPDATE outbox SET payload = payload || char(10) || ?, not_before = MAX(not_before, ?) WHERE id = ?")
        .run(event, wake.notBefore ?? now, batch.id);
    }
    return true;
  }).immediate();
}

export function readDelivery(db: Database, id: string): Delivery | undefined {
  return db.prepare<[string], Delivery>(`
    SELECT id, kind, quest_id AS questId, target_thread_id AS threadId, fold_key AS foldKey, payload AS event,
      not_before AS notBefore, state, attempts
    FROM outbox WHERE id = ?
  `).get(id);
}

export function reportDeliveryNames(db: Database, id: string, questId: QuestId): string[] {
  return db.prepare<[QuestId, string, string], string>(`
    SELECT COALESCE(w.name, '') FROM outbox o
    LEFT JOIN history h ON h.quest_id = ? AND h.kind = 'worker-report' AND json_extract(h.detail, '$.id') = o.id
    LEFT JOIN report_records r ON r.id = unhex(o.id, '-')
      AND EXISTS (SELECT 1 FROM history p WHERE p.id = r.history_id AND p.quest_id = o.quest_id)
    LEFT JOIN workers w ON w.thread_id = COALESCE(r.thread_id, json_extract(h.detail, '$.threadId'))
    WHERE o.id = ? OR o.fold_parent_id = ? ORDER BY o.rowid
  `).pluck().all(questId, id, id);
}

export function forgeDeliveryReviewers(db: Database, id: string) {
  return db.prepare<[string, string], string | null>(`
    SELECT forge_reviewer FROM outbox WHERE id = ? OR fold_parent_id = ? ORDER BY rowid
  `).pluck().all(id, id);
}

export function dueDeliveries(db: Database, now: number, kind?: "ask-default" | "ask-effect"): string[] {
  return db.prepare<[number, string?], { id: string }>(
    `SELECT id FROM outbox WHERE state = 'pending' AND not_before <= ?
      AND ${kind ? "kind = ?" : "kind NOT IN ('ask-default', 'ask-effect')"} ORDER BY rowid`,
  ).all(now, ...(kind ? [kind] : [])).map(({ id }) => id);
}
