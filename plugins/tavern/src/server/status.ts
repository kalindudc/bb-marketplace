import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ThreadId } from "../core/ids.ts";
import { plainWords } from "../core/plain-words.ts";
import type { Settings } from "../core/settings.ts";
import { statusReminder, type SlackStatus } from "../core/status.ts";
import type { Database } from "../store/db.ts";
import { deliveryHeld, readGlobalPause } from "../store/pause.ts";
import { readQuest } from "../store/quests.ts";
import { appendStatus, finishStatusTurns, hasStatus, recoverStatusSlack, setStatusSlack } from "../store/status.ts";
import { resolveThreadIdentity } from "./identity.ts";

type StatusInput = { text: string; step?: string; minutesLeft?: number; slack?: boolean };
type PrepareSlack = (threadId: ThreadId, text: string) => (() => Promise<SlackStatus>) | undefined;
const MINUTE = 60_000;

export function createStatusService(bb: BbPluginApi, db: Database, settings: () => Readonly<Settings>,
  hasStep: (threadId: ThreadId, step: string) => boolean, prepareSlack: PrepareSlack, now = Date.now, toolName = "tavern_status") {
  type Watch = { observedAt: number; turnId?: string; remindedAt?: number; done?: boolean };
  const watches = new Map<ThreadId, Watch>();
  recoverStatusSlack(db);
  const remind = db.prepare(`INSERT INTO status_reminders VALUES (?, ?, ?)
    ON CONFLICT(thread_id) DO UPDATE SET turn_id = excluded.turn_id, at = excluded.at`);
  const reminder = db.prepare<[ThreadId, string], number>("SELECT at FROM status_reminders WHERE thread_id = ? AND turn_id = ?").pluck();
  const clearReminder = db.prepare("DELETE FROM status_reminders WHERE thread_id = ?");
  const workerName = db.prepare<[ThreadId], string>("SELECT name FROM workers WHERE thread_id = ?").pluck();
  const unfinished = db.prepare<[], ThreadId>(`SELECT DISTINCT json_extract(detail, '$.threadId') FROM history
    WHERE kind = 'status' AND json_extract(detail, '$.ended') IS NULL
    UNION SELECT h.thread_id FROM slot_holders h JOIN slots s USING (quest_id, revision) JOIN quests q USING (quest_id)
      WHERE q.state = 'open' AND q.retired_at IS NULL AND h.deleted_at IS NULL
    UNION SELECT thread_id FROM status_reminders`).pluck();

  function ownerOf(threadId: ThreadId) {
    const owner = resolveThreadIdentity(db, threadId);
    if (owner && owner.job !== "descendant" && owner.state !== "fenced" && readQuest(db, owner.questId)?.state === "open") return owner;
  }

  async function boundary(threadId: ThreadId, signal?: AbortSignal) {
    const [event] = await bb.sdk.threads.events.list({ threadId, signal, order: "desc", limit: "1",
      types: ["turn/started", "turn/completed"] });
    if (event?.type === "turn/started" && event.scope.kind === "turn") return { id: event.scope.turnId, at: event.createdAt, seq: event.seq };
  }

  async function currentActivity(threadId: ThreadId, turn: { at: number; seq: number }, signal?: AbortSignal) {
    try {
      const { pendingTodos } = await bb.sdk.threads.experimental_headState({ threadId, signal });
      if (!pendingTodos || pendingTodos.updatedAt < turn.at || pendingTodos.sourceSeq < turn.seq) return;
      const doing = pendingTodos.items.filter(item => item.status === "in_progress");
      if (doing.length === 1) return plainWords(doing[0].text).replace(/\s+/g, " ");
    } catch {
      if (!signal?.aborted) bb.log.warn("Tavern could not read the Keeper’s current activity for its automatic update.");
    }
  }

  bb.events.on("thread.active", ({ thread: { id } }) => {
    if (ownerOf(id)?.job === "keeper") watches.set(id, { observedAt: now() });
  });
  for (const event of ["thread.idle", "thread.failed", "thread.archived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread: { id } }) => {
      if (resolveThreadIdentity(db, id) || watches.has(id)) finishStatusTurns(db, id);
      if (watches.delete(id)) clearReminder.run(id);
    });
  }

  async function recover(signal: AbortSignal) {
    const candidates = unfinished.all();
    for (let i = 0; i < candidates.length && !signal.aborted; i += 200) {
      const ids = candidates.slice(i, i + 200);
      const threads = await bb.sdk.threads.list({ threadIds: ids, includeHidden: true, limit: ids.length, signal });
      if (signal.aborted) return;
      const byId = new Map(threads.map(thread => [thread.id, thread]));
      for (const id of ids) {
        if (watches.has(id)) continue;
        const thread = byId.get(id);
        if (thread?.status === "active" && thread.archivedAt === null && thread.deletedAt === null && ownerOf(id)) {
          const turn = await boundary(id, signal);
          if (signal.aborted) return;
          if (turn && !watches.has(id)) {
            finishStatusTurns(db, id, turn.id);
            if (ownerOf(id)?.job === "keeper") watches.set(id, { observedAt: turn.at, turnId: turn.id, remindedAt: reminder.get(id, turn.id) });
          }
        } else {
          finishStatusTurns(db, id);
          clearReminder.run(id);
        }
      }
    }
  }

  async function post(threadId: ThreadId, { text, step, minutesLeft, slack }: StatusInput, signal: AbortSignal) {
    const owner = ownerOf(threadId);
    if (!owner) throw new Error("Choose an open quest you are working on.");
    if (slack && owner.job !== "keeper") throw new Error("Only a Keeper can send an update to a raven’s Slack thread.");
    if (step !== undefined && !hasStep(threadId, step)) throw new Error("Choose a step from this quest’s plan.");
    const line = plainWords(text).replace(/\s+/g, " ");
    if (!line || line.length > 280) throw new Error("Write a short update in plain words, up to 280 characters.");
    const turn = await boundary(threadId, signal);
    if (!turn || signal.aborted) throw new Error("Post a status during the running turn.");
    const current = ownerOf(threadId);
    if (!current || current.questId !== owner.questId) throw new Error("This quest is no longer yours to update.");
    const deliver = slack ? prepareSlack(threadId, line) : undefined;
    if (slack && !deliver) throw new Error("Slack is only available on a quest with a Slack raven.");
    finishStatusTurns(db, threadId, turn.id);
    if (hasStatus(db, threadId, turn.id, line)) return "Already posted in this turn.";
    const id = appendStatus(db, owner.questId, now(), {
      threadId, turnId: turn.id, author: owner.job === "keeper" ? owner.name : workerName.get(threadId)!,
      text: line, ...(step !== undefined && { step }), ...(minutesLeft !== undefined && { minutesLeft }),
      ...(deliver && { slack: "pending" }),
    });
    if (deliver) void Promise.resolve().then(deliver)
      .then(result => setStatusSlack(db, id, result), () => setStatusSlack(db, id, "failed"))
      .catch(() => bb.log.warn("Tavern could not record a status update’s Slack delivery."));
    return deliver ? "Posted in Tavern. Slack delivery is pending." : "Posted in Tavern.";
  }

  async function sweep(signal?: AbortSignal) {
    if (readGlobalPause(db)) return;
    const { statusRemindMinutes, statusAutoMinutes } = settings();
    for (const [threadId, watch] of watches) {
      if (signal?.aborted) return;
      const due = watch.remindedAt === undefined ? watch.observedAt + statusRemindMinutes * MINUTE
        : watch.remindedAt + statusAutoMinutes * MINUTE;
      if (watch.done || now() < due) continue;
      const owner = ownerOf(threadId);
      if (owner?.job !== "keeper") {
        watches.delete(threadId);
        clearReminder.run(threadId);
        finishStatusTurns(db, threadId);
        continue;
      }
      if (deliveryHeld(db, owner.questId)) continue;
      try {
        const turn = await boundary(threadId, signal);
        if (signal?.aborted || watches.get(threadId) !== watch || deliveryHeld(db, owner.questId) || !ownerOf(threadId)) continue;
        if (!turn) continue;
        finishStatusTurns(db, threadId, turn.id);
        if (watch.turnId !== turn.id) {
          watch.turnId = turn.id;
          watch.observedAt = turn.at;
          watch.remindedAt = reminder.get(threadId, turn.id);
        }
        const at = now();
        if (hasStatus(db, threadId, turn.id)) {
          watch.done = true;
        } else if (watch.remindedAt === undefined && at - turn.at >= statusRemindMinutes * MINUTE) {
          remind.run(threadId, turn.id, at);
          watch.remindedAt = at;
          await bb.sdk.threads.send({ threadId, mode: "steer", originPluginId: bb.pluginId, input: [{
            type: "text", text: statusReminder(toolName),
            mentions: [], visibility: "agent-only",
          }] });
        } else if (watch.remindedAt !== undefined && at - watch.remindedAt >= statusAutoMinutes * MINUTE) {
          const activity = await currentActivity(threadId, turn, signal);
          if (signal?.aborted || watches.get(threadId) !== watch || deliveryHeld(db, owner.questId) || !ownerOf(threadId)) continue;
          if (!hasStatus(db, threadId, turn.id)) {
            const postedAt = now();
            const waited = Math.floor((postedAt - turn.at) / MINUTE);
            const base = `${owner.name} is still working: ${waited} min`;
            const text = activity && base.length + activity.length + 3 <= 280 ? `${base} · ${activity}` : base;
            appendStatus(db, owner.questId, postedAt, { threadId, turnId: turn.id, author: "Tavern",
              text, automatic: true, keeper: owner.name, waited });
          }
          watch.done = true;
        }
      } catch {
        if (!signal?.aborted) bb.log.warn("Tavern could not check or remind a working Keeper.");
      }
    }
  }
  return { post, sweep, recover };
}

export type StatusService = ReturnType<typeof createStatusService>;
