import { type SetupStatus } from "../core/setup-rpc.ts";
import type { Database } from "./db.ts";

export function setupStatus(db: Database): SetupStatus {
  return db.prepare<[], SetupStatus>("SELECT state, thread_id AS threadId, at, method FROM setup WHERE id = 1").get()!;
}

export function isSetupThread(db: Database, threadId: string): boolean {
  return db.prepare("SELECT 1 FROM setup_threads WHERE thread_id = ?").get(threadId) !== undefined;
}

export function latestSetupThread(db: Database) {
  return db.prepare<[], { threadId: string; startedAt: number }>(
    "SELECT thread_id AS threadId, started_at AS startedAt FROM setup_threads WHERE root_thread_id IS NULL ORDER BY rowid DESC LIMIT 1").get();
}

export function beginSetup(db: Database, threadId: string, at: number): void {
  db.transaction(() => {
    db.prepare("INSERT INTO setup_threads (thread_id, started_at) VALUES (?, ?)").run(threadId, at);
    db.prepare("UPDATE setup SET state = 'in-progress', thread_id = ?, at = ?, method = NULL WHERE id = 1").run(threadId, at);
  }).immediate();
}

export function dismissSetup(db: Database, at: number): SetupStatus {
  db.prepare("UPDATE setup SET state = 'not-now', at = ? WHERE id = 1 AND state IN ('not-started', 'in-progress')").run(at);
  return setupStatus(db);
}

export function completeSetup(db: Database, method: NonNullable<SetupStatus["method"]>, at: number): boolean {
  return db.prepare("UPDATE setup SET state = 'done', method = ?, at = ? WHERE id = 1 AND state <> 'done'").run(method, at).changes > 0;
}

export function firstStartSetupHint(db: Database): boolean {
  return db.prepare(`UPDATE setup SET start_hint_shown = 1
    WHERE id = 1 AND start_hint_shown = 0 AND state IN ('not-started', 'in-progress')`).run().changes > 0;
}
