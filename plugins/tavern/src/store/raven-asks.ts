import type { Database } from "./db.ts";

export type RavenAsk = { ravenId: string; handle: number; askId: string; version: number; thread: string; sentAt: number | null; closed: number; batchSent: number };
const fields = "raven_id AS ravenId, handle, ask_id AS askId, version, thread, sent_at AS sentAt, closed, batch_sent AS batchSent";
export const ravenAsk = (db: Database, id: string, handle: number) =>
  db.prepare<[string, number], RavenAsk>(`SELECT ${fields} FROM raven_asks WHERE raven_id = ? AND handle = ?`).get(id, handle);
export const ravenOfferForAsk = (db: Database, askId: string) =>
  db.prepare<[string], RavenAsk>(`SELECT ${fields} FROM raven_asks WHERE ask_id = ? AND sent_at IS NOT NULL`).get(askId);
export const threadRavenAsks = (db: Database, id: string, thread: string) =>
  db.prepare<[string, string], RavenAsk>(`SELECT ${fields} FROM raven_asks WHERE raven_id = ? AND thread = ?`).all(id, thread);
export const offeredRavenAsks = (db: Database) =>
  db.prepare<[], RavenAsk>(`SELECT ${fields} FROM raven_asks WHERE (sent_at IS NOT NULL OR batch_sent > 0) AND closed = 0 ORDER BY rowid`).all();
export function reserveRavenAsk(db: Database, id: string, askId: string, version: number, thread: string, numbered: boolean) {
  return db.transaction(() => {
    const handle = numbered
      ? (db.prepare<[string], { next: number }>("SELECT COALESCE(MAX(handle), 0) + 1 AS next FROM raven_asks WHERE raven_id = ?").get(id)!.next)
      : -(db.prepare<[], { next: number }>("SELECT COALESCE(MAX(rowid), 0) + 1 AS next FROM raven_asks").get()!.next);
    const result = db.prepare(`INSERT INTO raven_asks (raven_id, handle, ask_id, version, thread, closed)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(ask_id) DO NOTHING`).run(id, handle, askId, version, thread, +!numbered);
    return result.changes ? handle : undefined;
  }).immediate();
}
