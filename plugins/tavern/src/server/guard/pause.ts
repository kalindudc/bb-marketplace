import {
  experimental_PluginRpcRefusal, type BbPluginApi, type MessageDispatchHookContext, type MessageDispatchHookDecision,
} from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../../core/ids.ts";
import { writePauseMarker } from "../../guard/grants-file.ts";
import type { Database } from "../../store/db.ts";
import { deliveryHeld, readGlobalPause, readQuestHold, setGlobalPause, setQuestHold } from "../../store/pause.ts";
import { readQuest } from "../../store/quests.ts";
import { resolveSetupIdentity, resolveThreadIdentity } from "../identity.ts";
import { SWEEP_MS } from "../outbox.ts";

export function createPauseControl(bb: BbPluginApi, db: Database, dataDir: string, timeoutMs: () => number, changed?: () => void) {
  const requests = new Set<ThreadId>();
  let recheck = true;
  let releasing = false;
  const syncMarker = () => writePauseMarker(dataDir, {
    all: Boolean(readGlobalPause(db)),
    quests: db.prepare<[], { quest_id: QuestId }>("SELECT quest_id FROM quest_holds").all().map(({ quest_id }) => quest_id),
  });
  syncMarker();

  function flags(questId?: QuestId) {
    if (questId && !readQuest(db, questId)) {
      throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Quest not found." });
    }
    return { global: readGlobalPause(db), quest: questId ? readQuestHold(db, questId) : null };
  }

  async function inspect(
    questId?: QuestId, mode: "observe" | "stop" | "release" = "observe", signal?: AbortSignal,
    limit?: { elapsed: () => boolean; deadline: Promise<never> }, openOnly = false,
  ) {
    const managed = db.prepare<[QuestId | null, QuestId | null, number], { threadId: ThreadId; questId: QuestId | null }>(`
      WITH managed AS (
        SELECT thread_id, quest_id FROM slot_holders
        UNION SELECT thread_id, NULL FROM setup_threads
        UNION SELECT thread_id, quest_id FROM workers
        UNION SELECT d.thread_id, d.quest_id FROM guard_descendants d
          WHERE NOT EXISTS (SELECT 1 FROM slot_holders h WHERE h.thread_id = d.thread_id)
            AND NOT EXISTS (SELECT 1 FROM workers w WHERE w.thread_id = d.thread_id)
      )
      SELECT thread_id AS threadId, quest_id AS questId FROM managed
      WHERE (? IS NULL OR quest_id = ?)
      AND NOT (? AND quest_id IS NOT NULL AND quest_id IN (SELECT quest_id FROM quests WHERE state = 'closed' OR retired_at IS NOT NULL))
      AND (
        EXISTS (SELECT 1 FROM settings WHERE key = 'outbox.paused')
        OR quest_id IN (SELECT quest_id FROM quest_holds)
      )
      ORDER BY threadId
    `).all(questId ?? null, questId ?? null, Number(openOnly));
    const stops = new Set<ThreadId>();
    const held: ThreadId[] = [];
    for (const { threadId, questId: ownedBy } of managed) {
      if (signal?.aborted) break;
      if (mode === "release" && (questId ? readGlobalPause(db) : ownedBy && readQuestHold(db, ownedBy))) continue;
      try {
        if (limit?.elapsed()) {
          held.push(threadId);
          stops.add(threadId);
          continue;
        }
        const lookup = bb.sdk.threads.get({ threadId });
        const thread = await (limit ? Promise.race([lookup, limit.deadline]) : lookup);
        if (signal?.aborted) break;
        if (!(ownedBy ? deliveryHeld(db, ownedBy) : readGlobalPause(db)) || thread.archivedAt !== null || thread.deletedAt !== null) continue;
        held.push(threadId);
        const display = thread.runtime.displayStatus;
        const running = thread.status === "active" || display === "starting" || display === "stopping";
        if (running) stops.add(threadId);
        if (mode === "stop" && running && display !== "stopping" && !requests.has(threadId)) {
          requests.add(threadId);
          void bb.sdk.threads.stop({ threadId }).catch((error: unknown) => {
            bb.log.warn(`Tavern could not stop ${threadId}: ${String(error)}`);
          }).finally(() => {
            requests.delete(threadId);
            changed?.();
          });
        }
      } catch (error) {
        if (signal?.aborted) break;
        if (error instanceof Error && "status" in error && (error.status === 404 || error.status === 410)) continue;
        bb.log.warn(`Tavern could not confirm the stop for ${threadId}: ${String(error)}`);
        held.push(threadId);
        stops.add(threadId);
      }
    }
    return { stopping: held.filter((id) => stops.has(id) || requests.has(id)), heldThreads: held.length };
  }

  async function status(questId?: QuestId, mode: "observe" | "stop" = "observe", openOnly = false) {
    const scope = flags(questId);
    const hold = scope.global ?? scope.quest;
    const progress = hold ? await inspect(questId, mode, undefined, undefined, openOnly) : { stopping: [], heldThreads: 0 };
    const { stopping, heldThreads } = progress;
    const time = hold?.since == null ? "" : ` ${new Date(hold.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
    const label = stopping.length ? `Pausing · ${stopping.length} stopping` : hold ? `Paused${time}` : "Not paused";
    const waiting = stopping.length ? ` Waiting for BB to confirm: ${stopping.join(", ")}.` : "";
    const detail = hold
      ? `${scope.global ? "Pause all" : "This quest’s pause"} holds ${heldThreads} Tavern ${heldThreads === 1 ? "thread" : "threads"} and their deliveries. It does not undo work already started.${waiting}`
      : questId ? "This quest is not paused." : "Tavern is not paused. Any quest you paused stays paused.";
    return { ...scope, ...progress, label, detail };
  }

  async function pause(questId?: QuestId) {
    flags(questId);
    db.transaction(() => {
      if (questId) setQuestHold(db, questId, true);
      else setGlobalPause(db, true);
      syncMarker();
    }).immediate();
    changed?.();
    return status(questId, "stop");
  }

  const selected = (questId?: QuestId) => questId ? readQuestHold(db, questId) : readGlobalPause(db);

  async function release(questId: QuestId | undefined, since: number | null, client = false) {
    if (releasing) return { released: false, stopping: [] };
    releasing = true;
    let elapsed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        elapsed = true;
        reject(new Error("Stop confirmation lookup timed out"));
      }, Math.min(SWEEP_MS, timeoutMs()));
    });
    try {
      const { stopping } = await inspect(questId, "release", undefined, { elapsed: () => elapsed, deadline });
      const canResume = client && (since === null || Date.now() - since >= timeoutMs());
      if ((stopping.length && !canResume) || selected(questId)?.since !== since) return { released: false, stopping };
      if (questId) setQuestHold(db, questId, false);
      else setGlobalPause(db, false);
      syncMarker();
      recheck = true;
      changed?.();
      return { released: true, stopping };
    } finally {
      clearTimeout(timer);
      releasing = false;
    }
  }

  async function resume(questId?: QuestId) {
    flags(questId);
    const hold = selected(questId);
    const result = hold && await release(questId, hold.since, true);
    if (result && !result.released) {
      const detail = result.stopping.length ? `Tavern is still stopping: ${result.stopping.join(", ")}.` : "The pause changed.";
      throw new experimental_PluginRpcRefusal({ code: "conflict", message: `${detail} Check the pause status before resuming.` });
    }
    const current = await status(questId);
    return result?.stopping.length ? { ...current, detail: `Resumed without stop confirmation for ${result.stopping.join(", ")}. ${current.detail}` } : current;
  }

  function wait(context: MessageDispatchHookContext): MessageDispatchHookDecision | undefined {
    const owner = resolveThreadIdentity(db, context.thread.id);
    if (!owner && !resolveSetupIdentity(db, context.thread.id)) return;
    if (readGlobalPause(db)) return { action: "wait", reason: "Pause all is on. Your message will wait until Tavern resumes." };
    if (owner && readQuestHold(db, owner.questId)) return { action: "wait", reason: "This quest is paused. Your message will wait until the quest resumes." };
  }

  async function typedResume(context: MessageDispatchHookContext) {
    if (!wait(context)) return;
    const owner = resolveThreadIdentity(db, context.thread.id);
    if (!owner || owner.state === "fenced") return;
    const rows = context.queuedMessages.length
      ? context.queuedMessages.map((row) => ({
        ...row, text: row.content.filter((block) => block.type === "text").map((block) => block.text).join("\n"),
      }))
      : context.experimental_submission === null ? [{ ...context, text: context.input.text, createdAt: Date.now() }] : [];
    for (const row of rows) {
      if (row.initiator !== "user" || row.senderThreadId !== null || row.originPluginId !== null ||
          (row.origin !== "app" && row.origin !== null)) continue;
      const command = row.text.trim().toLowerCase();
      if (command !== "resume all" && command !== "resume quest") continue;
      const questId = command === "resume quest" ? owner.questId : undefined;
      const hold = selected(questId);
      if (hold && (hold.since === null || row.createdAt >= hold.since)) await release(questId, hold.since);
    }
  }

  async function sweep(signal: AbortSignal) {
    if (readGlobalPause(db) || db.prepare("SELECT 1 FROM quest_holds LIMIT 1").get()) {
      await inspect(undefined, "stop", signal);
    }
    if (!recheck || signal.aborted) return;
    // Recheck outside the dispatch hook, so core can finish the dispatch before draining its queue.
    recheck = false;
    try {
      await bb.experimental_hooks.recheck("message.dispatch");
    } catch (error) {
      recheck = true;
      if (!signal.aborted) bb.log.warn(`Tavern could not recheck queued messages: ${String(error)}`);
    }
  }

  return { pause, resume, status, sweep, typedResume, wait };
}

export type PauseControl = ReturnType<typeof createPauseControl>;
