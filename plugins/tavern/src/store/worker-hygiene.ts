import type { QuestId, ThreadId } from "../core/ids.ts";
import type { WorkerJob } from "../core/jobs.ts";
import type { WorkState } from "../core/work.ts";
import type { WorkerRetention } from "../core/worker-retention.ts";
import type { Database } from "./db.ts";

export type CleanupWorker = {
  threadId: ThreadId; questId: QuestId; name: string; job: WorkerJob; state: string; placementRule: string | null;
  finishedAt: number | null; keepReason: string | null; keepUntil: number | null; archiveHandledAt: number | null;
  archiveIssue: string | null; retryAt: number | null; recheckRequest: string | null; ending: number;
};
const workerRows = `SELECT w.thread_id AS threadId, w.quest_id AS questId, w.name, w.job, w.state,
  w.placement_rule AS placementRule, w.finished_at AS finishedAt, w.keep_reason AS keepReason, w.keep_until AS keepUntil,
  w.archive_handled_at AS archiveHandledAt, w.archive_issue AS archiveIssue, w.archive_retry_at AS retryAt,
  w.recheck_request AS recheckRequest, (q.state = 'closed' OR q.retired_at IS NOT NULL) AS ending
  FROM workers w JOIN quests q USING (quest_id)`;
const notKeeper = `NOT EXISTS (SELECT 1 FROM slot_holders s WHERE s.thread_id = w.thread_id)`;

export function cleanupWorker(db: Database, threadId: ThreadId) {
  return db.prepare<[ThreadId], CleanupWorker>(`${workerRows} WHERE w.thread_id = ? AND ${notKeeper}`).get(threadId);
}

export function cleanupCandidates(db: Database, questId?: QuestId) {
  return questId === undefined ? db.prepare<[], CleanupWorker>(`${workerRows}
    WHERE w.archive_handled_at IS NULL AND ${notKeeper} AND (w.state = 'released' OR q.state = 'closed' OR q.retired_at IS NOT NULL
      OR w.finished_at IS NOT NULL OR EXISTS (SELECT 1 FROM worker_activity a WHERE a.thread_id = w.thread_id AND a.reported = 1))`).all()
    : db.prepare<[QuestId], CleanupWorker>(`${workerRows} WHERE w.quest_id = ? AND w.archive_handled_at IS NULL AND ${notKeeper}`).all(questId);
}

export const finishNotice = (threadId: ThreadId, at: number) => `worker-finished:${threadId}:${at}`;

export function resetWorkerFinish(db: Database, threadId: ThreadId) {
  const at = db.prepare<[ThreadId], number | null>("SELECT finished_at FROM workers WHERE thread_id = ?").pluck().get(threadId);
  if (at == null) return false;
  db.prepare("UPDATE workers SET finished_at = NULL WHERE thread_id = ?").run(threadId);
  db.prepare("UPDATE outbox SET state = 'cancelled' WHERE id = ? AND state IN ('pending', 'held')").run(finishNotice(threadId, at));
  return true;
}

export function workerFacts(db: Database, worker: CleanupWorker): WorkerRetention {
  const { threadId, questId, job, recheckRequest, keepUntil, keepReason } = worker;
  const flags = db.prepare<{ threadId: ThreadId; questId: QuestId }, Record<string, number>>(`SELECT
    EXISTS(SELECT 1 FROM workers w JOIN quests q USING (quest_id) WHERE w.thread_id = @threadId
      AND q.kind = 'outpost' AND w.round_interval_ms IS NOT NULL) AS standing,
    EXISTS(SELECT 1 FROM wakes WHERE quest_id = @questId AND owner_thread_id = @threadId AND state IN ('scheduled', 'fired')) AS watch,
    EXISTS(SELECT 1 FROM asks WHERE quest_id = @questId AND asker_thread_id = @threadId AND answer IS NULL
      AND withdrawn_reason IS NULL AND held_act_id IS NULL) AS ask,
    EXISTS(SELECT 1 FROM held_acts WHERE quest_id = @questId AND actor_thread_id = @threadId AND state IN ('waiting', 'escalated')) AS held,
    EXISTS(SELECT 1 FROM outbox WHERE quest_id = @questId AND target_thread_id = @threadId AND state IN ('pending', 'held')) AS queued,
    EXISTS(SELECT 1 FROM worker_activity WHERE thread_id = @threadId AND reported = 1)
      AND COALESCE((SELECT r.status FROM report_records r WHERE r.thread_id = @threadId ORDER BY r.history_id DESC LIMIT 1),
        (SELECT json_extract(h.detail, '$.status') FROM history h
          WHERE h.quest_id = @questId AND h.kind = 'worker-report' AND json_extract(h.detail, '$.threadId') = @threadId
          ORDER BY h.id DESC LIMIT 1)) = 'done' AS reported`).get({ threadId, questId })!;
  const work = db.prepare<[QuestId, ThreadId], { kind: "pr" | "deploy"; state: WorkState }>(`SELECT
    CASE WHEN w.kind = 'pr' AND w.state IN ('draft', 'in-review', 'changes-requested', 'approved', 'queued') THEN 'pr' ELSE 'deploy' END AS kind, w.state
    FROM work_items w WHERE w.quest_id = ? AND w.owner_thread_id = ? AND (
      w.kind = 'pr' AND w.state IN ('draft', 'in-review', 'changes-requested', 'approved', 'queued')
      OR w.kind = 'deploy' AND w.state IN ('planned', 'queued')
      OR EXISTS (SELECT 1 FROM work_deployments wd JOIN deployments d ON wd.deployment = d.id
        WHERE wd.quest_id = w.quest_id AND wd.item = w.id AND d.state IN ('pending', 'in-progress') AND NOT EXISTS (
          SELECT 1 FROM work_deployments wd2 JOIN deployments d2 ON wd2.deployment = d2.id
          WHERE wd2.quest_id = wd.quest_id AND wd2.item = wd.item AND d2.environment = d.environment AND (d2.at, d2.id) > (d.at, d.id)
        ))
    ) ORDER BY kind DESC, w.state = 'changes-requested' DESC LIMIT 1`).get(questId, threadId);

  let verdictDue = false, recheck = false;
  if (job === "warden") {
    verdictDue = !db.prepare("SELECT 1 FROM verdicts WHERE quest_id = ? AND checker_thread_id = ? LIMIT 1").get(questId, threadId);
    // A reported commit only binds the Warden to PRs on which the forge observed that exact head.
    recheck = recheckRequest !== null || !!db.prepare(`SELECT 1 FROM work_items w
      WHERE w.quest_id = @questId AND w.kind = 'pr' AND w.state IN ('draft', 'in-review', 'changes-requested', 'approved', 'queued')
        AND EXISTS (SELECT 1 FROM forge_events e JOIN verdicts v ON v.quest_id = e.quest_id AND v.commit_sha = e.change_head
          WHERE e.quest_id = w.quest_id AND e.item = w.id AND v.checker_thread_id = @threadId)
        AND (SELECT change_head FROM forge_events e WHERE e.quest_id = w.quest_id AND e.item = w.id AND change_head IS NOT NULL
          ORDER BY observed_at DESC, rowid DESC LIMIT 1) NOT IN (
            SELECT commit_sha FROM verdicts WHERE quest_id = w.quest_id AND checker_thread_id = @threadId
          ) LIMIT 1`).get({ questId, threadId });
  }
  const reason = !work ? null : work.kind === "deploy" ? "Deploy pending" : work.state === "draft" ? "Draft PR open"
    : work.state === "changes-requested" ? "PR changes requested" : work.state === "approved" ? "PR approved, not merged"
      : work.state === "queued" ? "PR waiting to merge" : "PR in review";
  return { standing: !!flags.standing, watch: job === "wanderer" && !!flags.watch, work: reason, recheck, verdictDue,
    ask: !!flags.ask, held: !!flags.held, queued: !!flags.queued, reported: !!flags.reported,
    ...(keepUntil !== null && keepReason !== null && { keep: { until: keepUntil, reason: keepReason } }) };
}
