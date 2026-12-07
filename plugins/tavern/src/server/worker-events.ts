import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { enqueueWake } from "../store/outbox.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readQuest } from "../store/quests.ts";
import { resetWorkerFinish } from "../store/worker-hygiene.ts";
import { stopWorkerActivity } from "../store/workers.ts";

function endWorkerTurn(db: Database) {
  const idle = db.prepare<[ThreadId, number | null, number | null], { questId: QuestId; reported: number }>(`
    UPDATE worker_activity SET running_since = NULL WHERE thread_id = ? AND running_since IS NOT NULL
    AND (? IS NULL OR running_since = ?) RETURNING quest_id AS questId, reported`);
  const running = db.prepare<[QuestId], unknown>(`SELECT 1 FROM worker_activity a JOIN workers w USING (thread_id)
    WHERE a.quest_id = ? AND a.running_since IS NOT NULL AND w.round_interval_ms IS NULL LIMIT 1`);
  const round = db.prepare<[ThreadId], number>("SELECT round_interval_ms FROM workers WHERE thread_id = ?").pluck();
  const pending = db.prepare<[QuestId, number], unknown>(
    "SELECT 1 FROM outbox WHERE quest_id = ? AND state = 'pending' AND not_before <= ? LIMIT 1",
  );
  return db.transaction((threadId: ThreadId, at: number, since: number | null = null) => {
    const ended = idle.get(threadId, since, since);
    if (!ended) return;
    const { questId, reported } = ended;
    if (reported || deliveryHeld(db, questId) || readQuest(db, questId)?.state !== "open") return;
    if (round.get(threadId) != null) {
      appendHistory(db, { questId, at, kind: "worker-round-done", detail: { threadId } });
      return;
    }
    db.prepare("UPDATE worker_activity SET quiet_at = ? WHERE thread_id = ?").run(at, threadId);
    appendHistory(db, { questId, at, kind: "worker-quiet", detail: { threadId } });
    if (!running.get(questId) && !pending.get(questId, at)) {
      enqueueWake(db, { id: `all-idle:${randomUUID()}`, questId, kind: "all-idle",
        event: "All workers are idle. No report is waiting." }, at);
    }
  }).immediate;
}

export function observeWorkerTurns(bb: BbPluginApi, db: Database, now = Date.now) {
  const active = db.prepare(`UPDATE worker_activity SET running_since = ?, reported = 0, long_noted = 0
    WHERE thread_id = ? AND running_since IS NULL
      AND thread_id IN (SELECT thread_id FROM workers WHERE state <> 'released')`);
  const end = endWorkerTurn(db);
  bb.events.on("thread.active", ({ thread }) => db.transaction(() => {
    if (active.run(now(), thread.id).changes) resetWorkerFinish(db, thread.id);
  })());
  bb.events.on("thread.idle", ({ thread }) => end(thread.id, now()));
  for (const event of ["thread.archived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => { stopWorkerActivity(db, thread.id); });
  }
}

export function recoverWorkerIdle(bb: BbPluginApi, db: Database, now: number, signal?: AbortSignal) {
  return reconcileWorkerTurns(bb, db, null, now, signal);
}

export function sweepLongWorkers(bb: BbPluginApi, db: Database, longMs: number, now: number, signal?: AbortSignal) {
  return reconcileWorkerTurns(bb, db, longMs, now, signal);
}

async function reconcileWorkerTurns(
  bb: BbPluginApi, db: Database, longMs: number | null, now: number, signal?: AbortSignal,
): Promise<void> {
  const due = db.prepare<number[], { threadId: ThreadId; questId: QuestId; since: number }>(`
    SELECT a.thread_id AS threadId, a.quest_id AS questId, running_since AS since
    FROM worker_activity a JOIN quests q USING (quest_id)
    WHERE q.state = 'open' AND q.retired_at IS NULL AND ${longMs === null ? "running_since IS NOT NULL" : "long_noted = 0 AND running_since <= ?"}
  `).all(...(longMs === null ? [] : [now - longMs]));
  const end = endWorkerTurn(db);
  const note = db.transaction(({ threadId, questId, since }: typeof due[number], threshold: number) => {
    if (deliveryHeld(db, questId) || readQuest(db, questId)?.state !== "open") return;
    const changed = db.prepare(`UPDATE worker_activity SET long_noted = 1
      WHERE thread_id = ? AND running_since = ? AND long_noted = 0`).run(threadId, since);
    if (!changed.changes) return;
    appendHistory(db, { questId, at: now, kind: "worker-running-long", detail: { threadId, since } });
    enqueueWake(db, { id: `running-long:${threadId}:${since}`, questId, kind: "running-long",
      event: `Worker ${threadId} is still running after ${threshold / 60_000} minutes.` }, now);
  }).immediate;
  const clear = db.prepare("UPDATE worker_activity SET running_since = NULL WHERE thread_id = ? AND running_since = ?");
  for (const worker of due) {
    if (signal?.aborted) return;
    const { threadId, since } = worker;
    try {
      const thread = await bb.sdk.threads.get({ threadId, signal });
      if (signal?.aborted) return;
      if (thread.archivedAt !== null || thread.deletedAt !== null || thread.status === "pending") {
        clear.run(threadId, since);
      } else if (thread.status === "idle") {
        end(threadId, now, since);
      } else if (longMs !== null && thread.runtime.displayStatus === "active") {
        note(worker, longMs);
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
