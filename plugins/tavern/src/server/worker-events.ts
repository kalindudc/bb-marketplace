import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { enqueueWake } from "../store/outbox.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readQuest } from "../store/quests.ts";
import { stopWorkerActivity } from "../store/workers.ts";

export function observeWorkerTurns(bb: BbPluginApi, db: Database, now = Date.now) {
  const active = db.prepare(`UPDATE worker_activity SET running_since = ?, reported = 0, long_noted = 0
    WHERE thread_id = ? AND running_since IS NULL
      AND thread_id IN (SELECT thread_id FROM workers WHERE state <> 'released')`);
  const idle = db.prepare<[ThreadId], { questId: QuestId; reported: number }>(`
    UPDATE worker_activity SET running_since = NULL WHERE thread_id = ? AND running_since IS NOT NULL
    RETURNING quest_id AS questId, reported`);
  const running = db.prepare<[QuestId], unknown>("SELECT 1 FROM worker_activity WHERE quest_id = ? AND running_since IS NOT NULL LIMIT 1");
  const pending = db.prepare<[QuestId], unknown>("SELECT 1 FROM outbox WHERE quest_id = ? AND state = 'pending' LIMIT 1");
  bb.events.on("thread.active", ({ thread }) => { active.run(now(), thread.id); });
  bb.events.on("thread.idle", ({ thread }) => db.transaction(() => {
    const ended = idle.get(thread.id);
    if (!ended) return;
    const { questId, reported } = ended;
    if (reported || deliveryHeld(db, questId) || readQuest(db, questId)?.state === "closed") return;
    const at = now();
    db.prepare("UPDATE worker_activity SET quiet_at = ? WHERE thread_id = ?").run(at, thread.id);
    appendHistory(db, { questId, at, kind: "worker-quiet", detail: { threadId: thread.id } });
    if (!running.get(questId) && !pending.get(questId)) {
      enqueueWake(db, { id: `all-idle:${randomUUID()}`, questId, kind: "all-idle",
        event: "All workers are idle. No report is waiting." }, at);
    }
  }).immediate());
  for (const event of ["thread.archived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => { stopWorkerActivity(db, thread.id); });
  }
}

export async function sweepLongWorkers(
  bb: BbPluginApi, db: Database, longMs: number, now: number, signal?: AbortSignal,
): Promise<void> {
  const due = db.prepare<[number], { threadId: ThreadId; questId: QuestId; since: number }>(`
    SELECT a.thread_id AS threadId, a.quest_id AS questId, running_since AS since
    FROM worker_activity a JOIN quests q USING (quest_id)
    WHERE long_noted = 0 AND running_since <= ? AND q.state = 'open'
  `).all(now - longMs);
  const note = db.transaction(({ threadId, questId, since }: typeof due[number]) => {
    if (deliveryHeld(db, questId) || readQuest(db, questId)?.state !== "open") return;
    const changed = db.prepare(`UPDATE worker_activity SET long_noted = 1
      WHERE thread_id = ? AND running_since = ? AND long_noted = 0`).run(threadId, since);
    if (!changed.changes) return;
    appendHistory(db, { questId, at: now, kind: "worker-running-long", detail: { threadId, since } });
    enqueueWake(db, { id: `running-long:${threadId}:${since}`, questId, kind: "running-long",
      event: `Worker ${threadId} is still running after ${longMs / 60_000} minutes.` }, now);
  }).immediate;
  const clear = db.prepare("UPDATE worker_activity SET running_since = NULL WHERE thread_id = ? AND running_since = ?");
  for (const worker of due) {
    if (signal?.aborted) return;
    const { threadId, questId, since } = worker;
    if (deliveryHeld(db, questId)) continue;
    try {
      const thread = await bb.sdk.threads.get({ threadId, signal });
      if (signal?.aborted) return;
      if (thread.archivedAt !== null || thread.deletedAt !== null || thread.status === "idle" || thread.status === "pending") {
        clear.run(threadId, since);
      } else if (thread.runtime.displayStatus === "active") {
        note(worker);
      }
    } catch (error) {
      if (signal?.aborted) return;
      if (error instanceof Error && "status" in error && (error.status === 404 || error.status === 410)) {
        clear.run(threadId, since);
      } else {
        bb.log.warn(`Tavern could not check whether worker ${threadId} is still running: ${String(error)}`);
      }
    }
  }
}
