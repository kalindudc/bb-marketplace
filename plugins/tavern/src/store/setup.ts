import { z } from "zod";
import { setupChecks, type SetupChecks, type SetupStatus } from "../core/setup-rpc.ts";
import { isSettingKey, SETTINGS_CATALOG } from "../core/settings.ts";
import type { Database } from "./db.ts";

export function setupStatus(db: Database): SetupStatus {
  const status = db.prepare<[], SetupStatus>("SELECT state, thread_id AS threadId, at, method FROM setup WHERE id = 1").get()!;
  if (!status.threadId) return status;
  const row = db.prepare<[string], { applied: string; checks: string | null }>(
    "SELECT applied_settings AS applied, read_back AS checks FROM setup_threads WHERE thread_id = ?").get(status.threadId);
  if (!row) return status;
  const changed = z.array(z.string()).parse(JSON.parse(row.applied)).filter(isSettingKey).map(key => SETTINGS_CATALOG[key].label);
  const checks = row.checks ? setupChecks.parse(JSON.parse(row.checks)) : null;
  const waiting = setupWaiting(db, status.threadId);
  const outcome = db.prepare<[string], { state: string }>(
    "SELECT state FROM settings_decided WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1").get(status.threadId)?.state;
  return { ...status, progress: {
    stage: status.state === "done" ? "done" : waiting === "settings" ? "preview" : waiting ? "asking" : changed.length ? "applied" : "reading",
    changed, checks, outcome: outcome === "declined" || outcome === "stale" ? outcome : null,
  } };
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

function setupWaiting(db: Database, threadId: string) {
  if (db.prepare("SELECT 1 FROM setup_asks WHERE thread_id = ? AND answer IS NULL LIMIT 1").get(threadId)) return "ask";
  const where = "thread_id IN (SELECT thread_id FROM setup_threads WHERE thread_id = ? OR root_thread_id = ?)";
  if (db.prepare(`SELECT 1 FROM settings_pending WHERE ${where} LIMIT 1`).get(threadId, threadId)) return "settings";
  if (db.prepare(`SELECT 1 FROM setup_holds WHERE ${where} AND state = 'waiting' LIMIT 1`).get(threadId, threadId)) return "hold";
}

export function recordSetupApplied(db: Database, threadId: string, keys: readonly string[]) {
  const row = db.prepare<[string], { root: string }>(
    "SELECT COALESCE(root_thread_id, thread_id) AS root FROM setup_threads WHERE thread_id = ?").get(threadId);
  if (!row) return;
  const previous = db.prepare<[string], string>(
    "SELECT applied_settings FROM setup_threads WHERE thread_id = ?").pluck().get(row.root)!;
  const applied = [...new Set([...z.array(z.string()).parse(JSON.parse(previous)), ...keys])];
  db.prepare("UPDATE setup_threads SET applied_settings = ? WHERE thread_id = ?").run(JSON.stringify(applied), row.root);
}

export function finishSetup(db: Database, threadId: string, checks: SetupChecks, at: number) {
  return db.transaction(() => {
    const status = setupStatus(db);
    if (status.threadId !== threadId || !status.progress ||
        status.progress.stage !== "reading" && status.progress.stage !== "applied") return false;
    db.prepare("UPDATE setup_threads SET read_back = ? WHERE thread_id = ?").run(JSON.stringify(checks), threadId);
    return completeSetup(db, status.progress.changed.length ? "confirmation" : "settings", at);
  }).immediate();
}

export function firstStartSetupHint(db: Database): boolean {
  return db.prepare(`UPDATE setup SET start_hint_shown = 1
    WHERE id = 1 AND start_hint_shown = 0 AND state IN ('not-started', 'in-progress')`).run().changes > 0;
}
