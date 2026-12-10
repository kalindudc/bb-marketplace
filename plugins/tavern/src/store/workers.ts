import type { QuestId, ThreadId } from "../core/ids.ts";
import type { WorkerJob } from "../core/jobs.ts";
import type { Database } from "./db.ts";
import { voidSlotGrants } from "./grants.ts";
import { appendHistory } from "./history.ts";
import { cancelWakes } from "./wakes.ts";
import { observedHead } from "./verdicts.ts";

type Worker = { threadId: ThreadId; questId: QuestId; job: WorkerJob; name: string; family: string; state: string; placementRule: string | null };
type NewWorker = Omit<Worker, "state" | "placementRule"> & { brief: string; placementRule?: string; roundIntervalMs?: number;
  hiredAt?: number; hiredBy?: ThreadId; hiredByRevision?: number; model?: string };

export function readWorker(db: Database, threadId: ThreadId): Worker | undefined {
  return db.prepare<[ThreadId], Worker>(`SELECT thread_id AS threadId, quest_id AS questId, job, name,
    model_family AS family, state, placement_rule AS placementRule FROM workers WHERE thread_id = ?`).get(threadId);
}

export function insertWorker(db: Database, worker: NewWorker): void {
  const { threadId, questId, job, name, family, brief, placementRule, roundIntervalMs, hiredAt, hiredBy, hiredByRevision, model } = worker;
  db.prepare(`INSERT INTO workers (thread_id, quest_id, job, name, model_family, state, placement_rule, round_interval_ms,
    hired_at, hired_by, hired_by_revision, model) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`)
    .run(threadId, questId, job, name, family, placementRule ?? null, roundIntervalMs ?? null, hiredAt ?? null, hiredBy ?? null,
      hiredByRevision ?? null, model || null);
  db.prepare("INSERT INTO worker_activity (thread_id, quest_id, brief) VALUES (?, ?, ?)").run(threadId, questId, brief);
}

export function releaseWorker(db: Database, questId: QuestId, target: ThreadId, at: number,
  { closing = false, note, cost }: { closing?: boolean; note?: string; cost?: number | null } = {}): void {
  const verdict = db.prepare<[QuestId, ThreadId], { commit: string; work: string | null; id: string }>(`
    SELECT commit_sha AS "commit", work_item AS work, id FROM verdicts
    WHERE quest_id = ? AND checker_thread_id = ? ORDER BY rowid DESC LIMIT 1`).get(questId, target);
  const replaced = verdict && db.prepare(`SELECT 1 FROM verdicts WHERE supersedes = ? AND checker_thread_id <> ?`).get(verdict.id, target);
  const head = verdict?.work && db.prepare<[QuestId, string], string>(`SELECT ${observedHead} FROM work_items w
    WHERE w.quest_id = ? AND w.id = ?`).pluck().get(questId, verdict.work);
  const reported = db.prepare(`SELECT 1 FROM reports WHERE thread_id = ? UNION ALL
    SELECT 1 FROM history WHERE quest_id = ? AND kind = 'worker-report' AND json_extract(detail, '$.threadId') = ? LIMIT 1`)
    .get(target, questId, target);
  const reason = closing ? "quest-closed" : replaced ? "replaced" : head && head !== verdict?.commit ? "superseded" : reported ? "reported" : "unreported";
  const changed = db.prepare(`UPDATE workers SET state = 'released', ended_reason = ?, release_note = ?, cost_at_end = ?
    WHERE thread_id = ? AND state <> 'released'`).run(reason, note ?? null, cost ?? null, target);
  if (!changed.changes) return;
  voidSlotGrants(db, target);
  stopWorkerActivity(db, target);
  cancelWakes(db, { questId, ownerThreadId: target }, "worker released", at);
  db.prepare("UPDATE outbox SET target_thread_id = NULL WHERE target_thread_id = ? AND state = 'pending' AND kind = 'forge'").run(target);
  db.prepare("UPDATE outbox SET state = 'cancelled' WHERE target_thread_id = ? AND state = 'pending'").run(target);
  appendHistory(db, { questId, at, kind: "worker-released", detail: { threadId: target } });
}

export function workerBrief(db: Database, threadId: ThreadId): string | undefined {
  return db.prepare<[ThreadId], string>("SELECT brief FROM worker_activity WHERE thread_id = ?").pluck().get(threadId);
}

export function markWorkerReported(db: Database, threadId: ThreadId): void {
  db.prepare("UPDATE worker_activity SET reported = 1, quiet_at = NULL WHERE thread_id = ?").run(threadId);
}

export function stopWorkerActivity(db: Database, threadId: ThreadId): void {
  db.prepare("UPDATE worker_activity SET running_since = NULL, quiet_at = NULL WHERE thread_id = ?").run(threadId);
}
