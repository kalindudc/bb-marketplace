import { invocationDigest } from "../core/act.ts";
import type { ThreadId } from "../core/ids.ts";
import { discardPendingGrant, fenceGuard, grantDirectory, grantRefusal, grantUsed, guardFenced, issueGrant } from "../guard/grants-file.ts";
import type { Database } from "./db.ts";
import { recordReceipt } from "../server/receipts.ts";
import { appendHistory } from "./history.ts";
import { readHeld, type HeldAct } from "./held-acts.ts";

const directories = new WeakMap<Database, string>();
export const GRANT_MS = 30 * 60 * 1000;

export function useGrantDirectory(db: Database, dataDir: string): void {
  directories.set(db, dataDir);
}

export function voidSlotGrants(db: Database, threadId: ThreadId): void {
  const dataDir = directories.get(db);
  if (!dataDir) return;
  fenceGuard(grantDirectory(dataDir, threadId));
  const descendants = db.prepare<[ThreadId], { threadId: ThreadId }>(
    "SELECT thread_id AS threadId FROM guard_descendants WHERE root_thread_id = ?",
  ).all(threadId);
  for (const child of descendants) fenceGuard(grantDirectory(dataDir, child.threadId));
}

export function voidKeeperGrants(db: Database, threadId: ThreadId, at: number): void {
  const dataDir = directories.get(db);
  if (!dataDir) return;
  const rows = db.prepare<[ThreadId, ThreadId], string>(`
    SELECT id FROM held_acts WHERE state = 'approved' AND digest IS NOT NULL
      AND (issued_by_thread_id = ? OR actor_thread_id = ?)
  `).pluck().all(threadId, threadId);
  voidSlotGrants(db, threadId);
  for (const id of rows) reconcileGrant(db, dataDir, readHeld(db, id)!, at);
}

export function publishGrant(dataDir: string, row: HeldAct, now: number): void {
  if (row.state !== "approved" || row.expiresAt === null || row.expiresAt <= now) return;
  issueGrant(grantDirectory(dataDir, row.actor), {
    threadId: row.actor, digest: row.digest, expiresAt: row.expiresAt, issuerThreadId: row.issuer ?? undefined,
    invocation: invocationDigest(row.match.act),
  }, row.id);
}

export function reconcileGrant(db: Database, dataDir: string, row: HeldAct, now: number): void {
  const dir = grantDirectory(dataDir, row.actor);
  const refusal = grantRefusal(dir, row.id);
  const used = !refusal && grantUsed(dir, row.id);
  const fenced = guardFenced(dir) || (row.issuer !== null && guardFenced(grantDirectory(dataDir, row.issuer)));
  if (!refusal && !used && !fenced && row.expiresAt !== null && row.expiresAt > now) {
    publishGrant(dataDir, row, now);
    return;
  }
  discardPendingGrant(dir, row.digest, row.id);
  db.transaction(() => {
    const state = used ? "used" : "expired";
    const reason = refusal?.reason ?? null;
    db.prepare("UPDATE held_acts SET state = ?, refused_reason = ? WHERE id = ?").run(state, reason, row.id);
    appendHistory(db, { questId: row.questId, at: now, kind: `held-act-${reason ? "refused-at-use" : state}`,
      detail: { id: row.id, ...(reason && { reason }) } });
    if (reason && refusal) recordReceipt(db, { key: `act:${row.id}`, threadId: row.actor, label: `Refused at use: ${reason}`, at: refusal.at });
  })();
}
