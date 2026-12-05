import { randomUUID } from "node:crypto";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { ledgerPage, LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import type { WorkFilters, WorkState } from "../core/work.ts";
import type { Database } from "./db.ts";
import { appendHistory } from "./history.ts";
import { enqueueWake } from "./outbox.ts";
import { recordWakeFact } from "./wakes.ts";

export type WorkItem = {
  id: string; kind: "pr" | "deploy" | "rollback"; title: string; track: string; step: string | null;
  owner: ThreadId | null; state: WorkState; forge: string | null; url: string | null; checkout: string | null;
  own: number; updatedAt: number; command: string | null; undo: string | null; reverts: string | null;
};
export type Dependency = string | { item: string; needs: "merged" | "deployed" };
const fields = `id, kind, title, track, step, owner_thread_id AS owner, state, forge, url, checkout, own, reverts,
  updated_at AS updatedAt, rollback_command AS command, rollback_undo AS undo`;
const unsatisfied = `(needed.state <> d.needs AND NOT (d.needs = 'merged' AND
  (needed.state = 'deployed' OR (needed.kind = 'pr' AND needed.state = 'deploy-failed'))))`;
const depsJoin = `FROM work_deps d JOIN work_items needed ON needed.quest_id = d.quest_id AND needed.id = d.dependency`;
const canStart = `NOT EXISTS (SELECT 1 ${depsJoin}
  WHERE d.quest_id = w.quest_id AND d.item = w.id AND ${unsatisfied})`;

export const readWork = (db: Database, questId: QuestId, id: string) =>
  db.prepare<[QuestId, string], WorkItem>(`SELECT ${fields} FROM work_items WHERE quest_id = ? AND id = ?`).get(questId, id);
export const readWorkUrl = (db: Database, questId: QuestId, forge: string, url: string) =>
  db.prepare<[QuestId, string, string], WorkItem>(`SELECT ${fields} FROM work_items WHERE quest_id = ? AND forge = ? AND url = ? AND kind = 'pr'`).get(questId, forge, url);

export function setDependencies(db: Database, questId: QuestId, id: string, inputs: Dependency[]) {
  db.transaction(() => {
    db.prepare("DELETE FROM work_deps WHERE quest_id = ? AND item = ?").run(questId, id);
    for (const input of inputs) {
      const { item, needs } = typeof input === "string" ? { item: input, needs: "merged" } : input;
      if (id === item) throw new Error("Work dependencies cannot form a cycle.");
      if (!readWork(db, questId, item)) throw new Error(`Unknown work dependency: ${item}.`);
      db.prepare("INSERT INTO work_deps (quest_id, item, dependency, needs) VALUES (?, ?, ?, ?)").run(questId, id, item, needs);
    }
    const cyclic = db.prepare(`WITH RECURSIVE chain(id) AS (
      SELECT dependency FROM work_deps WHERE quest_id = ? AND item = ?
      UNION SELECT d.dependency FROM work_deps d JOIN chain c ON c.id = d.item WHERE d.quest_id = ?
    ) SELECT 1 FROM chain WHERE id = ?`).get(questId, id, questId, id);
    if (cyclic) throw new Error("Work dependencies cannot form a cycle.");
  }).immediate();
}

export function applyWorkFact(db: Database, questId: QuestId, id: string, state: WorkState, at: number, foldMs: number | null): void {
  db.transaction(() => {
    const old = readWork(db, questId, id);
    if (!old || old.state === "reverted" || old.state === state) return;
    if (state === "merged" && old.kind === "pr" && old.reverts) {
      applyWorkFact(db, questId, old.reverts, "reverted", at, foldMs);
    }
    const nextReady = db.prepare<[QuestId, string], { id: string; track: string }>(`
      SELECT w.id, w.track FROM work_items w JOIN work_deps d
      ON d.quest_id = w.quest_id AND d.item = w.id
      WHERE w.quest_id = ? AND d.dependency = ?
        AND w.state IN ('planned', 'draft', 'in-review', 'changes-requested', 'approved', 'queued') AND ${canStart}
      ORDER BY w.id
    `);
    const ready = new Set(nextReady.all(questId, id).map(row => row.id));
    db.prepare("UPDATE work_items SET state = ?, updated_at = ? WHERE quest_id = ? AND id = ?").run(state, at, questId, id);
    appendHistory(db, { questId, at, kind: "work-state", detail: { id, from: old.state, to: state } });
    recordWakeFact(db, questId, { kind: "work-item", item: id, is: state }, at);
    const unblocked = nextReady.all(questId, id).filter(row => !ready.has(row.id));
    if (!unblocked.length) return;
    appendHistory(db, { questId, at, kind: "work-unblocked", detail: { dependency: id, items: unblocked } });
    if (foldMs !== null) enqueueWake(db, { id: randomUUID(), questId, kind: "work-unblocked", foldMs,
      event: `Dependencies met:\n${unblocked.map(row => `${row.id} on track ${row.track}`).join("\n")}` }, at);
  }).immediate();
}

export function readWorkPage(db: Database, questId: QuestId, offset: number, filter: WorkFilters, size = LEDGER_PAGE_SIZE) {
  const params: (string | number)[] = [questId];
  let where = "w.quest_id = ?";
  for (const [key, field] of [["state", "state"], ["track", "track"], ["owner", "owner_thread_id"]] as const) {
    const value = filter[key];
    if (value === undefined) continue;
    where += key === "owner" && value === "keeper" ? ` AND w.${field} IS NULL` : ` AND w.${field} = ?`;
    if (key !== "owner" || value !== "keeper") params.push(value);
  }
  if (filter.query) {
    where += " AND instr(lower(w.id || ' ' || w.track || ' ' || w.title || ' ' || coalesce(w.url, '')), lower(?)) > 0";
    params.push(filter.query);
  }
  const counts = db.prepare<(string | number)[], { state: WorkState; count: number }>(`
    SELECT w.state, count(*) AS count FROM work_items w WHERE ${where} GROUP BY w.state
  `).all(...params);
  const rows = db.prepare<(string | number)[], Omit<WorkItem, "checkout"> & { waiting: number }>(`
    SELECT id, kind, title, track, step, owner_thread_id AS owner, state, forge, url, own, updated_at AS updatedAt, reverts,
      rollback_command AS command, rollback_undo AS undo,
      (SELECT merge_commit FROM forge_item_watch f WHERE f.quest_id = w.quest_id AND f.item = w.id) AS mergeCommit,
      (SELECT count(*) ${depsJoin} WHERE d.quest_id = w.quest_id AND d.item = w.id AND ${unsatisfied}) AS waiting
    FROM work_items w WHERE ${where}
    ORDER BY state IN ('changes-requested', 'approved', 'deploy-failed') DESC, updated_at DESC, rowid DESC LIMIT ? OFFSET ?
  `).all(...params, size + 1, offset);
  const trackCounts = db.prepare<[QuestId, string], { state: WorkState; count: number }>(`
    SELECT state, count(*) AS count FROM work_items WHERE quest_id = ? AND track = ? GROUP BY state
  `);
  const { items, nextOffset } = ledgerPage(rows, offset, size);
  const dependencies = db.prepare<[QuestId, string], { item: string; needs: string; state: WorkState }>(`
    SELECT d.dependency AS item, d.needs, needed.state ${depsJoin} WHERE d.quest_id = ? AND d.item = ? ORDER BY d.dependency
  `);
  const unblocks = db.prepare<[QuestId, string], string>("SELECT item FROM work_deps WHERE quest_id = ? AND dependency = ? ORDER BY item").pluck();
  return { section: "work", counts, total: counts.reduce((sum, row) => sum + row.count, 0), nextOffset,
    tracks: [...new Set(items.map(row => row.track))].map(track => ({ track, counts: trackCounts.all(questId, track) })),
    items: items.map(row => ({ ...row, dependsOn: dependencies.all(questId, row.id), unblocks: unblocks.all(questId, row.id) })) };
}
