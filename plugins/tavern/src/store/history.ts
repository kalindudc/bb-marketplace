import type { QuestId } from "../core/ids.ts";
import { ledgerPage } from "../core/ledger.ts";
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

type ForgeObservation = { id: string; event: string; head?: string; woke: boolean; count?: number };

export function recordForgeObservation(db: Database, questId: QuestId, at: number, detail: ForgeObservation, foldMs: number, foldAfter: number) {
  if (detail.head && foldMs > 0) {
    const previous = db.prepare<[QuestId, string], { id: number; at: number; kind: string; detail: string }>(`
      SELECT id, at, kind, detail FROM history WHERE quest_id = ? AND (
        kind IN ('standing-changed', 'quest-closed', 'quest-reopened', 'quest-paused', 'quest-resumed')
        OR kind IN ('forge-event', 'work-state') AND json_extract(detail, '$.id') = ?
      ) ORDER BY id DESC LIMIT 1`).get(questId, detail.id);
    if (previous?.kind === "forge-event" && previous.id > foldAfter && previous.at <= at && at - previous.at <= foldMs) {
      const saved = JSON.parse(previous.detail) as ForgeObservation;
      if (saved.event === detail.event && saved.head === detail.head) {
        updateHistoryDetail(db, previous.id, { ...saved, woke: saved.woke || detail.woke, count: (saved.count ?? 1) + 1 });
        return;
      }
    }
  }
  appendHistory(db, { questId, at, kind: "forge-event", detail });
}

export function readHistoryPage(db: Database, questId: QuestId, offset: number, size: number, kind?: string) {
  const rows = db.prepare<(string | number)[], Omit<HistoryEntry, "questId" | "detail"> & { detail: string }>(`
    SELECT h.at, h.kind, CASE WHEN r.id IS NULL THEN h.detail ELSE json_object('id', r.id, 'threadId', r.thread_id) END AS detail
    FROM history h LEFT JOIN reports r ON r.history_id = h.id
    WHERE h.quest_id = ? ${kind ? "AND h.kind = ?" : ""} ORDER BY h.id DESC LIMIT ? OFFSET ?
  `).all(questId, ...(kind ? [kind] : []), size + 1, offset);
  return { section: "history" as const, ...ledgerPage(rows.map((row): Record<string, unknown> => ({ ...row, detail: JSON.parse(row.detail) })), offset, size) };
}

export function readHistory(db: Database, questId: QuestId, limit: number): HistoryEntry[] {
  return db.prepare<[QuestId, number], Omit<HistoryEntry, "detail"> & { detail: string }>(
    "SELECT quest_id AS questId, at, kind, detail FROM history WHERE quest_id = ? ORDER BY id DESC LIMIT ?",
  ).all(questId, limit).map(({ detail, ...row }) => ({ ...row, detail: JSON.parse(detail) }));
}
