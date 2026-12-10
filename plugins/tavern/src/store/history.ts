import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";

export interface HistoryEntry {
  questId: QuestId;
  at: number;
  kind: string;
  detail: Record<string, unknown>;
}

const listeners = new WeakMap<Database, () => void>();

export function observeHistory(db: Database, changed: () => void): void {
  listeners.set(db, changed);
}

export function historyChanged(db: Database) {
  listeners.get(db)?.();
}

export function appendHistory(db: Database, entry: HistoryEntry): number {
  const result = db.prepare("INSERT INTO history (quest_id, at, kind, detail) VALUES (?, ?, ?, ?)")
    .run(entry.questId, entry.at, entry.kind, JSON.stringify(entry.detail));
  historyChanged(db);
  return Number(result.lastInsertRowid);
}

export function updateHistoryDetail(db: Database, id: number, detail: Record<string, unknown>) {
  db.prepare("UPDATE history SET detail = ? WHERE id = ?").run(JSON.stringify(detail), id);
  historyChanged(db);
}

export function readHistory(db: Database, questId: QuestId, limit: number): HistoryEntry[] {
  return db.prepare<[QuestId, number], Omit<HistoryEntry, "detail"> & { detail: string }>(
    "SELECT quest_id AS questId, at, kind, detail FROM history WHERE quest_id = ? ORDER BY id DESC LIMIT ?",
  ).all(questId, limit).map(({ detail, ...row }) => ({ ...row, detail: JSON.parse(detail) }));
}
