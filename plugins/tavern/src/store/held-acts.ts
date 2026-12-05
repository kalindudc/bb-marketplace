import { randomUUID } from "node:crypto";
import type { KeeperReview } from "../core/ask.ts";
import type { RollbackDetails } from "../core/work.ts";
import type { Approver, HeldMatch, HeldState } from "../core/held-acts.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "./db.ts";

type Row = {
  id: string;
  questId: QuestId;
  actor: ThreadId;
  digest: string;
  exact: string;
  approver: Approver;
  check: string | null;
  state: HeldState;
  cardThread: ThreadId | null;
  openedAt: number | null;
  expiresAt: number | null;
  issuer: ThreadId | null;
  callAt: number | null;
  rollbackContext: string | null;
  keeperReview: string | null;
  refusal: string | null;
};
export type HeldAct = Omit<Row, "exact" | "rollbackContext" | "keeperReview" | "refusal"> & {
  match: HeldMatch; rollback?: RollbackDetails; review?: KeeperReview; refusal?: string;
};
const decode = ({ exact, rollbackContext, keeperReview, refusal, ...row }: Row): HeldAct => ({ ...row, match: JSON.parse(exact),
  ...(rollbackContext && { rollback: JSON.parse(rollbackContext) }), ...(keeperReview && { review: JSON.parse(keeperReview) }),
  ...(refusal && { refusal }) });

const fields = `id, quest_id AS questId, actor_thread_id AS actor, digest, exact_act AS exact, approver,
  checked_by AS "check", state, card_thread_id AS cardThread, card_opened_at AS openedAt,
  grant_expiry AS expiresAt, issued_by_thread_id AS issuer, call_at AS callAt, rollback_context AS rollbackContext,
  keeper_review AS keeperReview, refused_reason AS refusal`;
const waiting = "state IN ('waiting', 'escalated')";

export function readHeld(db: Database, id: string): HeldAct | undefined {
  const row = db.prepare<[string], Row>(`SELECT ${fields} FROM held_acts WHERE id = ?`).get(id);
  return row && decode(row);
}

export function readHeldByIds(db: Database, ids: string[]): Map<string, HeldAct> {
  if (!ids.length) return new Map();
  const rows = db.prepare<[string], Row>(`SELECT ${fields} FROM held_acts WHERE id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ids));
  return new Map(rows.map((row) => [row.id, decode(row)]));
}

export function approvedForCall(db: Database, actor: ThreadId, digest: string): HeldAct | undefined {
  const row = db.prepare<[ThreadId, string], Row>(`SELECT ${fields} FROM held_acts
    WHERE actor_thread_id = ? AND digest = ? AND state = 'approved'`).get(actor, digest);
  return row && decode(row);
}

export function holdsForSweep(db: Database): { id: string }[] {
  return db.prepare<[], { id: string }>(`SELECT id FROM held_acts WHERE digest IS NOT NULL
    AND (state = 'approved' OR ${waiting} AND approver = 'user') ORDER BY rowid`).all();
}

export function openCard(db: Database, threadId: ThreadId): HeldAct | undefined {
  const row = db.prepare<[ThreadId], Row>(`SELECT ${fields} FROM held_acts WHERE card_thread_id = ? AND ${waiting}`).get(threadId);
  return row && decode(row);
}

export function getOrInsertHeld(
  db: Database, questId: QuestId, actor: ThreadId, receiptId: string, match: HeldMatch, approver: Approver, callAt?: number, rollback?: RollbackDetails,
): { row: HeldAct; inserted: boolean } {
  const found = db.prepare<[string, ThreadId, string], Row>(`SELECT ${fields} FROM held_acts
    WHERE receipt_id = ? OR (actor_thread_id = ? AND digest = ? AND (${waiting} OR state = 'approved'))
    ORDER BY rowid DESC LIMIT 1`).get(receiptId, actor, match.act.digest);
  if (found) return { row: decode(found), inserted: false };
  const id = randomUUID();
  db.prepare(`INSERT INTO held_acts
    (id, quest_id, actor_thread_id, kind, exact_act, target, approver, state, digest, receipt_id, call_at, rollback_context)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)`)
    .run(id, questId, actor, match.kind, JSON.stringify(match), match.target, approver, match.act.digest, receiptId, callAt ?? null, rollback ? JSON.stringify(rollback) : null);
  return { row: readHeld(db, id)!, inserted: true };
}

export function rememberConsent(
  db: Database, questId: QuestId, threadId: ThreadId, rowId: string, operation: string,
): boolean {
  return db.prepare(`INSERT INTO consent_uses VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .run(questId, threadId, rowId, operation).changes === 1;
}
