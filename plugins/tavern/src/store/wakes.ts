import type { QuestId, ThreadId } from "../core/ids.ts";
import { ledgerPage } from "../core/ledger.ts";
import { wakeText, type WakeCondition, type WakeFact, type WakeSpec } from "../core/wake.ts";
import type { Database } from "./db.ts";
import { appendHistory } from "./history.ts";
import { enqueueWake } from "./outbox.ts";

export type WakeOwner = { questId: QuestId; ownerThreadId: ThreadId | null };
type WakeRow = WakeSpec & WakeOwner & {
  id: string; createdAt: number; createdBy: ThreadId; matchedAt: number | null;
  fireCount: number; lastFiredAt: number | null; deliveryId: string | null;
  state: "scheduled" | "fired" | "done" | "cancelled" | "expired";
};
type StoredWake = Omit<WakeRow, "condition"> & { condition: string | null };
const decode = ({ condition, ...row }: StoredWake): WakeRow => ({
  ...row, condition: condition === null ? null : JSON.parse(condition) as WakeCondition,
});
const fields = `id, quest_id AS questId, owner_thread_id AS ownerThreadId, kind, next_at AS nextAt,
  interval_ms AS intervalMs, remaining, deadline, condition, note, state, created_at AS createdAt, created_by AS createdBy,
  matched_at AS matchedAt, fire_count AS fireCount, last_fired_at AS lastFiredAt, delivery_id AS deliveryId`;
const active = "state IN ('scheduled', 'fired')";
const byOwner = "quest_id = ? AND owner_thread_id IS ?";
const userSchedules = "id NOT LIKE 'round:%' AND id NOT LIKE 'probe:%'";
const order = "ORDER BY next_at, rowid";
type Filter = { questId?: QuestId; ownerThreadId?: ThreadId | null; id?: string; memberOnly?: boolean };
function scope(filter: Filter) {
  const clauses: string[] = [], args: (string | null)[] = [];
  for (const [key, column] of [["questId", "quest_id"], ["ownerThreadId", "owner_thread_id"], ["id", "id"]] as const) {
    if (filter[key] !== undefined) {
      clauses.push(`${column} IS ?`);
      args.push(filter[key]);
    }
  }
  return { sql: [active, ...(filter.memberOnly ? [userSchedules] : []), ...clauses].join(" AND "), args };
}

export function listWakes(db: Database, filter: Filter, offset: number, size: number) {
  const { sql, args } = scope(filter);
  const rows = db.prepare<(string | null | number)[], StoredWake>(
    `SELECT ${fields} FROM wakes WHERE ${sql} ${order} LIMIT ? OFFSET ?`,
  ).all(...args, size + 1, offset).map(decode);
  return ledgerPage(rows, offset, size);
}

export function nextWake(db: Database, { questId, ownerThreadId }: WakeOwner) {
  return db.prepare<[QuestId, ThreadId | null], { id: string; kind: WakeSpec["kind"]; nextAt: number }>(`
    SELECT id, kind, next_at AS nextAt FROM wakes WHERE ${active} AND ${byOwner} ${order} LIMIT 1
  `).get(questId, ownerThreadId);
}

export function insertWake(db: Database, owner: WakeOwner, id: string, spec: WakeSpec, by: ThreadId, at: number,
  caps: { wakesPerMember: number; wakesPerQuest: number }) {
  return db.transaction(() => {
    const { questId, ownerThreadId } = owner;
    const counts = db.prepare<[ThreadId | null, QuestId], { member: number | null; quest: number }>(`
      SELECT SUM(owner_thread_id IS ? AND id NOT LIKE 'probe:%') AS member, COUNT(*) AS quest FROM wakes WHERE quest_id = ? AND ${active}
    `).get(ownerThreadId, questId)!;
    if (!id.startsWith("probe:") && (counts.member ?? 0) >= caps.wakesPerMember) throw new Error("Wakes per member limit reached; cancel a wake first.");
    if (counts.quest >= caps.wakesPerQuest) throw new Error("Wakes per quest limit reached; wait or cancel a wake.");
    const { kind, nextAt, deadline, intervalMs, remaining, condition, note } = spec;
    db.prepare(`INSERT INTO wakes (id, quest_id, owner_thread_id, kind, next_at, interval_ms, remaining,
      deadline, condition, note, created_at, created_by, history_after)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT MAX(id) FROM history WHERE quest_id = ?), 0))
    `).run(id, questId, ownerThreadId, kind, nextAt, intervalMs, remaining, deadline,
      condition && JSON.stringify(condition), note, at, by, questId);
    appendHistory(db, { questId, at, kind: "wake-scheduled", detail: { id, threadId: by, kind, nextAt } });
    return { id, kind, nextAt, note, ...(deadline !== null && { deadline }) };
  }).immediate();
}

// Future producers call this with normalized facts, in the same transaction that records the fact.
export function recordWakeFact(db: Database, questId: QuestId, fact: WakeFact, observedAt: number): void {
  db.prepare(`
    UPDATE wakes SET matched_at = ?, next_at = ?
    WHERE quest_id = ? AND state = 'scheduled' AND matched_at IS NULL
      AND created_at <= ? AND deadline >= ?
      AND json_extract(condition, '$.kind') = ? AND json_extract(condition, '$.is') = ?
      AND (json_extract(condition, '$.item') IS NULL OR json_extract(condition, '$.item') IS ?)
  `).run(observedAt, observedAt, questId, observedAt, observedAt, fact.kind, fact.is, fact.item ?? null);
}

export function dueWakes(db: Database, at: number) {
  db.prepare(`
    UPDATE wakes SET matched_at = ?, next_at = ?
    WHERE state = 'scheduled' AND matched_at IS NULL AND json_extract(condition, '$.kind') = 'quest'
      AND EXISTS (SELECT 1 FROM history h WHERE h.quest_id = wakes.quest_id AND h.id > wakes.history_after
        AND h.at <= wakes.deadline AND h.kind = json_extract(wakes.condition, '$.is'))
  `).run(at, at);
  return db.prepare<[number], StoredWake>(
    `SELECT ${fields} FROM wakes WHERE state = 'scheduled' AND next_at <= ?
      AND (id NOT LIKE 'round:%' OR NOT EXISTS (
        SELECT 1 FROM outbox o WHERE o.target_thread_id = wakes.owner_thread_id AND o.kind = 'tell' AND o.state = 'pending'
      )) ${order}`,
  ).all(at).map(decode);
}

export function enqueueScheduledWake(db: Database, id: string, at: number): void {
  db.transaction(() => {
    const row = db.prepare<[string, number], StoredWake>(
      `SELECT ${fields} FROM wakes WHERE id = ? AND next_at <= ? AND state = 'scheduled'`,
    ).get(id, at);
    if (!row) return;
    if (row.kind === "tick") {
      const pending = db.prepare<[QuestId, ThreadId | null], number>(
        `SELECT 1 FROM wakes WHERE ${byOwner} AND kind = 'tick' AND state = 'fired' LIMIT 1`,
      ).pluck().get(row.questId, row.ownerThreadId);
      if (pending) return;
    }
    const number = row.fireCount + 1;
    const deliveryId = `wake:${id}:${number}${id.startsWith("round:") ? `:${row.nextAt}` : ""}`;
    const member = db.prepare<[ThreadId, ThreadId], string>(`
      SELECT name FROM slot_holders WHERE thread_id = ? UNION ALL SELECT name FROM workers WHERE thread_id = ?
    `).pluck().get(row.createdBy, row.createdBy) ?? "a Tavern member";
    enqueueWake(db, { id: deliveryId, questId: row.questId, threadId: row.ownerThreadId ?? undefined, kind: "wake",
      event: wakeText(id, number, row.note, row.createdAt, row.kind === "condition" && row.matchedAt === null, member) }, at);
    db.prepare("UPDATE wakes SET state = 'fired', delivery_id = ? WHERE id = ?").run(deliveryId, id);
  }).immediate();
}

export function scheduledTick(db: Database, deliveryId: string) {
  return db.prepare<[string], { deadline: number | null }>(
    "SELECT deadline FROM wakes WHERE delivery_id = ? AND kind = 'tick'",
  ).get(deliveryId);
}

export function finishProbeTick(db: Database, id: string, at: number, intervalMs: number) {
  db.prepare(`UPDATE wakes SET fire_count = fire_count + 1, last_fired_at = ?, next_at = ?, interval_ms = ?
    WHERE id = ? AND state = 'scheduled'`).run(at, at + intervalMs, intervalMs, id);
}

export function deferRoundForTell(db: Database, threadId: ThreadId, at: number) {
  const id = `round:${threadId}`;
  db.prepare(`UPDATE outbox SET state = 'cancelled' WHERE state = 'pending'
    AND id = (SELECT delivery_id FROM wakes WHERE id = ? AND state = 'fired')`).run(id);
  db.prepare(`UPDATE wakes SET state = 'scheduled', delivery_id = NULL, next_at = ? + interval_ms
    WHERE id = ? AND state IN ('scheduled', 'fired')`).run(at, id);
}

export function finishScheduledWake(db: Database, deliveryId: string, delivered: boolean, at: number): void {
  const row = db.prepare<[string], StoredWake>(
    `SELECT ${fields} FROM wakes WHERE delivery_id = ? AND state = 'fired'`,
  ).get(deliveryId);
  if (!row) return;
  if (!delivered) {
    db.prepare("UPDATE wakes SET state = 'cancelled' WHERE id = ?").run(row.id);
    return;
  }
  const nextAt = at + (row.intervalMs ?? 0);
  const remaining = row.remaining === null ? null : row.remaining - 1;
  const again = row.kind === "tick" && remaining !== 0 && (row.deadline === null || nextAt <= row.deadline);
  db.prepare(`UPDATE wakes SET state = ?, fire_count = fire_count + 1, last_fired_at = ?, remaining = ?,
    next_at = ?, delivery_id = NULL WHERE id = ?`).run(again ? "scheduled" : "done", at, remaining, again ? nextAt : row.nextAt, row.id);
  appendHistory(db, { questId: row.questId, at, kind: "wake-fired",
    detail: { id: row.id, deliveryId, scheduledBy: row.createdBy, number: row.fireCount + 1 } });
}

function discard(db: Database, sql: string, args: (string | number | null)[], state: "cancelled" | "expired", at: number, reason: string) {
  return db.transaction(() => {
    db.prepare(`UPDATE outbox SET state = 'cancelled' WHERE state IN ('held', 'pending')
      AND id IN (SELECT delivery_id FROM wakes WHERE ${sql})`).run(...args);
    const changes = db.prepare<(string | number | null)[], { id: string; questId: QuestId }>(`
      UPDATE wakes SET state = ? WHERE ${sql} RETURNING id, quest_id AS questId
    `).all(state, ...args);
    const quests = new Map<QuestId, string[]>();
    for (const { questId, id } of changes) {
      const ids = quests.get(questId);
      if (ids) ids.push(id);
      else quests.set(questId, [id]);
    }
    for (const [questId, ids] of quests) {
      appendHistory(db, { questId, at, kind: `wakes-${state}`, detail: { ids, reason } });
    }
    return changes.length;
  }).immediate();
}

export function cancelWakes(db: Database, filter: { questId: QuestId; ownerThreadId?: ThreadId | null } | { id: string },
  reason: string, at: number): number {
  const { sql, args } = scope(filter);
  return discard(db, sql, args, "cancelled", at, reason);
}

export function cancelOwnedWake(db: Database, owner: WakeOwner, id: string, at: number) {
  const { sql, args } = scope({ ...owner, id, memberOnly: true });
  return discard(db, sql, args, "cancelled", at, "cancelled by owner");
}

export function expireTicks(db: Database, at: number): void {
  discard(db, `${active} AND kind = 'tick' AND deadline < ?`, [at], "expired", at, "deadline reached");
}
