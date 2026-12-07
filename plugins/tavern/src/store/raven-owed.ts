import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";
import type { Raven } from "./ravens.ts";

export type Owed = {
  ravenId: string; itemId: string; kind: "arrival" | "follow-up" | "answer"; since: number;
  target: QuestId | null; deliveryId: string | null; response: string | null; backfilled: number;
  attempts: number; lastAttempt: number | null; lastError: string | null; failedAt: number | null;
  settledAt: number | null; settledBy: "keeper" | "tavern" | "fallback" | null; fallbackOutcome: Raven["outcome"];
};

const columns = `o.raven_id AS ravenId, o.item_id AS itemId, o.kind, o.owed_since AS since, o.target,
  o.delivery_id AS deliveryId, o.response, o.backfilled, o.attempts, o.last_attempt AS lastAttempt,
  o.last_error AS lastError, o.failed_at AS failedAt, o.settled_at AS settledAt,
  o.settled_by AS settledBy, o.fallback_outcome AS fallbackOutcome`;

export function recordOwed(db: Database, raven: Raven, itemId: string, kind: Owed["kind"], at: number,
  target?: QuestId, deliveryId?: string, response?: string) {
  if (raven.origin !== "reader" || !raven.thread) return;
  db.prepare(`INSERT INTO raven_owed (raven_id, item_id, kind, owed_since, target, delivery_id, response)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .run(raven.id, itemId, kind, at, target ?? null, deliveryId ?? null, response ?? null);
}

export function owedForRaven(db: Database, ravenId: string) {
  return db.prepare<[string], Owed>(`SELECT ${columns} FROM raven_owed o WHERE o.raven_id = ? ORDER BY o.rowid`).all(ravenId);
}

export function pendingOwed(db: Database, source: string) {
  return db.prepare<[string], Owed>(`SELECT ${columns} FROM raven_owed o
    JOIN ravens r ON r.raven_id = o.raven_id WHERE r.source = ? AND o.settled_at IS NULL AND o.failed_at IS NULL
    ORDER BY o.owed_since, o.rowid`).all(source);
}

export function unreportedOwed(db: Database) {
  return db.prepare<[], Owed>(`SELECT ${columns} FROM raven_owed o
    WHERE o.settled_at IS NULL AND o.failed_at IS NOT NULL AND o.reported_at IS NULL`).all();
}

export function reportOwed(db: Database, row: Owed, at: number) {
  return db.prepare("UPDATE raven_owed SET reported_at = ? WHERE raven_id = ? AND item_id = ? AND reported_at IS NULL")
    .run(at, row.ravenId, row.itemId).changes > 0;
}

export function retryAt(row: Owed, { backoffMinMs, backoffMaxMs }: { backoffMinMs: number; backoffMaxMs: number }) {
  return row.lastAttempt === null ? 0 : row.lastAttempt + Math.min(backoffMaxMs, backoffMinMs * 2 ** (row.attempts - 1));
}

export function recoverOwed(db: Database, at: number) {
  // A process exit cannot prove whether its adapter posted.
  db.prepare(`UPDATE raven_owed SET in_flight = 0, failed_at = ?, last_error = 'Tavern restarted before it could confirm delivery.'
    WHERE in_flight = 1`).run(at);
}

export function startOwedAttempt(db: Database, rows: Owed[], at: number) {
  if (!rows.length) return;
  const update = db.prepare(`UPDATE raven_owed SET in_flight = 1, attempts = attempts + 1, last_attempt = ?
    WHERE raven_id = ? AND item_id = ?`);
  db.transaction(() => { for (const row of rows) update.run(at, row.ravenId, row.itemId); }).immediate();
}

export function finishOwedAttempt(db: Database, rows: Owed[], at: number,
  result: { by: NonNullable<Owed["settledBy"]>; outcome: Raven["outcome"] } | { error: string; terminal: (row: Owed) => boolean }) {
  if (!rows.length) return;
  db.transaction(() => {
    if ("by" in result) {
      const settle = db.prepare(`UPDATE raven_owed SET in_flight = 0, settled_at = ?, settled_by = ?, fallback_outcome = ?
        WHERE raven_id = ? AND item_id = ?`);
      for (const row of rows) settle.run(at, result.by, result.outcome, row.ravenId, row.itemId);
    } else {
      const fail = db.prepare("UPDATE raven_owed SET in_flight = 0, last_error = ?, failed_at = ? WHERE raven_id = ? AND item_id = ?");
      for (const row of rows) fail.run(result.error, result.terminal(row) ? at : null, row.ravenId, row.itemId);
    }
  }).immediate();
}
