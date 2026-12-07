import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { currentHistoryEnd, markHomeQuestStarts } from "../store/home-quests.ts";
import { enqueueWake } from "../store/outbox.ts";
import { readHome } from "../store/quests.ts";
import { cancelWakes } from "../store/wakes.ts";
import { stopWorkerActivity } from "../store/workers.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { SWEEP_MS } from "./outbox.ts";

export function observeAssistantText(bb: BbPluginApi, db: Database, now: () => number = Date.now) {
  const replies = new Map<ThreadId, { at: number; text: string }>();
  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    const owner = resolveThreadIdentity(db, thread.id);
    if (!owner || owner.state === "fenced" || lastAssistantText === null) {
      replies.delete(thread.id);
      return;
    }
    replies.set(thread.id, { at: now(), text: lastAssistantText });
  });
  bb.events.on("thread.archived", ({ thread }) => { replies.delete(thread.id); });
  bb.events.on("thread.deleted", ({ thread }) => { replies.delete(thread.id); });

  return (threadId: ThreadId, before: number): string | null => {
    const reply = replies.get(threadId);
    return reply && reply.at < before ? reply.text : null;
  };
}

export function observeHomeQuestStarts(bb: BbPluginApi, db: Database) {
  let active: { threadId: ThreadId; through: number } | undefined;
  const homeOf = (threadId: ThreadId) => {
    const owner = resolveThreadIdentity(db, threadId);
    return owner?.job === "keeper" && owner.questKind === "home" && owner.state === "current" ? owner.questId : undefined;
  };
  bb.events.on("thread.active", ({ thread: { id } }) => {
    if (homeOf(id)) active = { threadId: id, through: currentHistoryEnd(db) };
  });
  bb.events.on("thread.idle", ({ thread: { id } }) => {
    if (active?.threadId !== id) return;
    const home = homeOf(id);
    if (home) markHomeQuestStarts(db, home, "seen_through", active.through);
    active = undefined;
  });
  for (const event of ["thread.failed", "thread.archived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread: { id } }) => {
      if (active?.threadId === id) active = undefined;
    });
  }
}

export function observeCompactions(bb: BbPluginApi, db: Database) {
  const seen = new Map<ThreadId, number>();
  const recorded = db.prepare<[QuestId, ThreadId], number>(`
    SELECT MAX(json_extract(detail, '$.sequence')) FROM history
    WHERE quest_id = ? AND kind = 'thread-compacted' AND json_extract(detail, '$.threadId') = ?
  `).pluck();
  bb.events.on("experimental_thread.events", async ({ thread: { id }, sequence }) => {
    const owner = resolveThreadIdentity(db, id);
    if (!owner || owner.state === "fenced" || owner.job === "descendant") return;
    const { questId } = owner;
    const after = seen.get(id) ?? recorded.get(questId, id) ?? 0;
    if (after >= sequence) return;
    try {
      const rows = await bb.sdk.threads.events.list({ threadId: id, afterSeq: String(after),
        beforeSeq: String(sequence + 1), types: ["thread/compacted"], order: "asc" });
      if (resolveThreadIdentity(db, id)?.state === "fenced") return;
      let cursor = Math.max(after, seen.get(id) ?? 0);
      for (const row of rows) {
        if (row.type !== "thread/compacted" || row.seq <= cursor) continue;
        appendHistory(db, { questId, at: row.createdAt, kind: "thread-compacted", detail: { threadId: id, sequence: row.seq } });
        cursor = row.seq;
        seen.set(id, cursor);
      }
      if (!rows.length) seen.set(id, Math.max(cursor, sequence));
    } catch {
      bb.log.warn(`Tavern could not record compaction history for ${id}.`);
    }
  });
  bb.events.on("thread.deleted", ({ thread }) => { seen.delete(thread.id); });
}

type Failure = {
  threadId: ThreadId;
  questId: QuestId;
  requestId: string | null;
  threadUpdatedAt: number | null;
  error: string | null;
  category: string | null;
  observedAt: number;
  token: string;
  final: number;
};

export function observeFailures(bb: BbPluginApi, db: Database, now: () => number = Date.now) {
  const columns = `thread_id AS threadId, quest_id AS questId, request_id AS requestId,
    thread_updated_at AS threadUpdatedAt, error, category, observed_at AS observedAt, token, final`;
  const current = db.prepare<[ThreadId], Failure>(`SELECT ${columns} FROM thread_failures WHERE thread_id = ?`);
  const pending = db.prepare<[number], Failure>(`SELECT ${columns} FROM thread_failures WHERE final = 0 AND observed_at <= ?`);
  const remove = db.prepare("DELETE FROM thread_failures WHERE thread_id = ? AND token = ?");
  const save = db.prepare(`
    INSERT INTO thread_failures (thread_id, quest_id, request_id, thread_updated_at, error, category, observed_at, token)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (thread_id) DO UPDATE SET request_id = excluded.request_id,
      thread_updated_at = excluded.thread_updated_at, error = excluded.error, category = excluded.category,
      observed_at = excluded.observed_at, token = excluded.token, final = 0
  `);
  const record = (threadId: ThreadId, requestId: string | null, updatedAt: number | null, error: string | null, category: string | null) => {
    const identity = resolveThreadIdentity(db, threadId);
    if (!identity || identity.state === "fenced") return;
    const previous = current.get(threadId);
    if (previous && ((requestId !== null && requestId === previous.requestId) ||
        (updatedAt !== null && updatedAt === previous.threadUpdatedAt))) return;
    const related = previous && !previous.final &&
      (requestId === null ? previous.threadUpdatedAt === null : previous.requestId === null);
    save.run(threadId, identity.questId, requestId ?? (related ? previous.requestId : null),
      updatedAt ?? (related ? previous.threadUpdatedAt : null), error ?? (related ? previous.error : null),
      category ?? (related ? previous.category : null), now(), randomUUID());
  };
  bb.events.on("thread.failed", ({ thread, error }) => { record(thread.id, null, thread.updatedAt, error, null); });
  bb.events.on("turn.failed", ({ threadId, requestId, errorInfo }) => { record(threadId, requestId, null, null, errorInfo?.category ?? null); });
  const clear = ({ thread }: { thread: { id: ThreadId } }) => {
    db.prepare("DELETE FROM thread_failures WHERE thread_id = ?").run(thread.id);
  };
  bb.events.on("thread.idle", clear);
  bb.events.on("thread.archived", clear);
  bb.events.on("thread.deleted", clear);

  const finalize = db.transaction(({ threadId, questId, requestId, error, observedAt, token }: Failure) => {
    const owner = resolveThreadIdentity(db, threadId);
    if (!owner || owner.state === "fenced") {
      remove.run(threadId, token);
      return;
    }
    const updated = db.prepare("UPDATE thread_failures SET final = 1 WHERE thread_id = ? AND token = ? AND final = 0")
      .run(threadId, token);
    if (!updated.changes) return;
    stopWorkerActivity(db, threadId);
    const at = now();
    if (owner.job !== "keeper") cancelWakes(db, { questId, ownerThreadId: threadId }, "worker finally failed", at);
    appendHistory(db, { questId, at, kind: "thread-failed", detail: { threadId, requestId, error } });
    const target = owner.job !== "keeper" ? { questId } : readHome(db);
    if (target && (owner.job !== "keeper" || target.questId !== questId)) {
      enqueueWake(db, {
        questId: target.questId, id: `failure:${threadId}:${requestId ?? observedAt}`, kind: "failure",
        event: `Thread ${threadId} in quest ${questId} failed with no retry pending.${error ? ` ${error}` : ""}`,
      }, at);
    }
  }).immediate;

  return async (signal?: AbortSignal) => {
    // Both event announcements and automatic retry handlers get a sweep to settle.
    for (const candidate of pending.all(now() - SWEEP_MS)) {
      if (signal?.aborted) return;
      const { threadId, token } = candidate;
      try {
        const queue = await bb.sdk.threads.queuedMessages.list({ threadId });
        if (queue.some(({ payload, state }) => payload.kind === "retry" && state !== "failed_exhausted")) continue;
        const thread = await bb.sdk.threads.get({ threadId });
        if (signal?.aborted) return;
        if (thread.status === "idle" || thread.archivedAt !== null || thread.deletedAt !== null) {
          remove.run(threadId, token);
        } else if (thread.status === "error" && thread.runtime.displayStatus === "error") {
          finalize(candidate);
        }
      } catch (error) {
        if (signal?.aborted) return;
        bb.log.warn(`Tavern could not check thread failure for ${threadId}: ${String(error)}`);
      }
    }
  };
}
