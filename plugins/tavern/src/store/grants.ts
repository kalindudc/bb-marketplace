import type { ThreadId } from "../core/ids.ts";
import { fenceGuard, grantDirectory, grantUsed, guardFenced, issueGrant } from "../guard/grants-file.ts";
import type { Database } from "./db.ts";
import { appendHistory } from "./history.ts";
import type { HeldAct } from "./held-acts.ts";

const directories = new WeakMap<Database, string>();
export const GRANT_MS = 30 * 60 * 1000;

export function useGrantDirectory(db: Database, dataDir: string): void {
  directories.set(db, dataDir);
}

export function voidSlotGrants(db: Database, threadId: ThreadId): void {
  const dataDir = directories.get(db);
  if (dataDir) fenceGuard(grantDirectory(dataDir, threadId));
}

export function publishGrant(dataDir: string, row: HeldAct, now: number): void {
  if (row.state !== "approved" || row.expiresAt === null || row.expiresAt <= now) return;
  issueGrant(grantDirectory(dataDir, row.actor), {
    threadId: row.actor, digest: row.digest, expiresAt: row.expiresAt, issuerThreadId: row.issuer ?? undefined,
  }, row.id);
}

export function reconcileGrant(db: Database, dataDir: string, row: HeldAct, now: number): void {
  const dir = grantDirectory(dataDir, row.actor);
  const used = grantUsed(dir, row.id);
  const fenced = guardFenced(dir) || (row.issuer !== null && guardFenced(grantDirectory(dataDir, row.issuer)));
  if (!used && !fenced && row.expiresAt !== null && row.expiresAt > now) {
    publishGrant(dataDir, row, now);
    return;
  }
  db.transaction(() => {
    const state = used ? "used" : "expired";
    db.prepare("UPDATE held_acts SET state = ? WHERE id = ?").run(state, row.id);
    appendHistory(db, { questId: row.questId, at: now, kind: `held-act-${state}`, detail: { id: row.id } });
  })();
}
