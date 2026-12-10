import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { plainWords } from "../core/plain-words.ts";
import type { Settings } from "../core/settings.ts";
import { workerRetention } from "../core/worker-retention.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { enqueueWake } from "../store/outbox.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readKeeperHandoff, readSlot } from "../store/slots.ts";
import { readSpendHold } from "../store/spend.ts";
import { cleanupCandidates, cleanupWorker, finishNotice, resetWorkerFinish, workerFacts, type CleanupWorker } from "../store/worker-hygiene.ts";
import { releaseWorker } from "../store/workers.ts";
import { requireBytes } from "./limit-settings.ts";
import { placedCheckoutIssue } from "./placed-release.ts";
import { retiredThread } from "./quests.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;
type Mode = "manual" | "finished" | "quest ended" | "previously released" | "archive observed";
const minute = 60_000;

function workerIsRunning(thread: Thread): boolean {
  const resting = ["idle", "error", "pending"];
  return thread.activeBackgroundAgentCount > 0 || !resting.includes(thread.status) || !resting.includes(thread.runtime.displayStatus);
}

export function createWorkerLifecycle(bb: BbPluginApi, db: Database, settings: () => Readonly<Settings>, now = Date.now,
  notify?: (threadId: ThreadId, text: string) => void, changed?: () => void,
  workerCost?: (threadId: ThreadId) => Promise<number | null>,
) {
  const releasing = new Set<ThreadId>();
  const loadThread = async (threadId: ThreadId, signal?: AbortSignal) => {
    const thread = await bb.sdk.threads.get({ threadId, ...(signal && { signal }) }).catch(error => {
      if (!retiredThread(error)) throw error;
      return null;
    });
    return thread && thread.archivedAt === null && thread.deletedAt === null ? thread : null;
  };
  async function archiveAffectsOtherThreads(threadId: ThreadId, signal?: AbortSignal) {
    const [cascade, descendants] = await Promise.all([
      bb.sdk.threads.experimental_listCascade({ threadIds: [threadId], action: "archive", signal }),
      bb.sdk.threads.experimental_listDescendants({ threadIds: [threadId], includeHidden: true, signal }),
    ]);
    const planned = cascade.threads.find(row => row.threadId === threadId);
    const children = descendants.threads.find(row => row.threadId === threadId);
    // The host's archive call cascades. Missing previews must not turn into permission to archive.
    return !planned || !children || planned.cascadeThreadIds.some(id => id !== threadId) || children.descendantIds.length > 0;
  }

  function blocked(worker: CleanupWorker, text: string) {
    const { threadId, questId } = worker;
    const at = now();
    db.transaction(() => {
      db.prepare("UPDATE workers SET archive_issue = ?, archive_retry_at = ? WHERE thread_id = ?")
        .run(text, at + settings().workerGraceMinutes * minute, threadId);
      if (worker.archiveIssue === text) return;
      const historyId = appendHistory(db, { questId, at, kind: "worker-archive-blocked", detail: { threadId, text } });
      enqueueWake(db, { id: `worker-archive-blocked:${historyId}`, questId, kind: "decision-notice", event: text }, at);
    }).immediate();
    if (worker.archiveIssue !== text) notify?.(threadId, text);
  }

  function keep(threadId: ThreadId, reason: string) {
    const config = settings();
    requireBytes("Keep reason", reason, config.planItemBytes);
    reason = plainWords(reason).replace(/\s+/g, " ").trim();
    if (!reason) throw new Error("Say why you will reuse this worker.");
    const until = now() + config.workerKeepMinutes * minute;
    const worker = cleanupWorker(db, threadId);
    if (!worker || worker.state === "released" || worker.ending || worker.archiveHandledAt !== null) {
      throw new Error("Choose an unreleased worker on an open quest.");
    }
    db.transaction(() => {
      resetWorkerFinish(db, threadId);
      db.prepare("UPDATE workers SET keep_reason = ?, keep_until = ? WHERE thread_id = ?").run(reason, until, threadId);
    }).immediate();
    changed?.();
    return { threadId, reason, until };
  }

  function stillFinished(worker: CleanupWorker) {
    const keeper = readSlot(db, worker.questId);
    return !!keeper && !worker.ending && worker.state !== "released" && !deliveryHeld(db, worker.questId) &&
      !readSpendHold(db, worker.questId) && !readKeeperHandoff(db, keeper.threadId) &&
      workerRetention(workerFacts(db, worker), now()) === null;
  }

  function graceEnded({ threadId, finishedAt }: CleanupWorker) {
    if (finishedAt === null) return false;
    const delivered = db.prepare<[string], number>("SELECT at FROM transcript_receipts WHERE id = ?")
      .pluck().get(`delivery:${finishNotice(threadId, finishedAt)}`);
    return delivered !== undefined && now() - delivered >= settings().workerGraceMinutes * minute;
  }

  async function release(threadId: ThreadId, mode: Mode = "manual", authorize?: () => unknown, signal?: AbortSignal, reason?: string) {
    const result = (state: string, stopping: boolean) => ({ threadId, state, stopping });
    if (releasing.has(threadId)) return result("releasing", true);
    releasing.add(threadId);
    try {
      const worker = cleanupWorker(db, threadId);
      if (!worker) throw new Error("Choose a worker, not a Keeper.");
      if (worker.archiveHandledAt !== null) return result("released", false);
      const current = () => {
        signal?.throwIfAborted();
        authorize?.();
        const fresh = cleanupWorker(db, threadId);
        if (!fresh || fresh.archiveHandledAt !== null ||
            mode === "finished" && (!stillFinished(fresh) || !graceEnded(fresh)) ||
            mode === "quest ended" && !fresh.ending ||
            mode === "previously released" && fresh.state !== "released") return;
        return fresh;
      };
      let cost: number | null = null;
      const markReleased = () => db.transaction(() => {
        resetWorkerFinish(db, threadId);
        releaseWorker(db, worker.questId, threadId, now(), { closing: Boolean(worker.ending), note: reason, cost });
        if (worker.state === "released" && cost !== null) db.prepare(`UPDATE workers SET cost_at_end = ? WHERE thread_id = ?
          AND cost_at_end IS NULL AND ended_reason IS NOT NULL`).run(cost, threadId);
      }).immediate();
      const markHandled = () => {
        db.prepare(`UPDATE workers SET archive_handled_at = ?, archive_issue = NULL, archive_retry_at = NULL WHERE thread_id = ?`)
          .run(now(), threadId);
        changed?.();
      };
      if (workerCost) cost = await workerCost(threadId);
      let thread = await loadThread(threadId, signal);
      if (!current() || mode === "archive observed" && thread) return result(worker.state, false);
      if ((mode === "manual" || mode === "quest ended") && worker.placementRule === null && thread) {
        markReleased();
        await bb.sdk.threads.stop({ threadId });
        thread = await loadThread(threadId, signal);
      }
      if (!thread) {
        if (!current()) return result(worker.state, false);
        markReleased();
        markHandled();
        return result("released", false);
      }
      const pending = () => {
        if (mode === "manual" && worker.placementRule !== null) {
          throw new Error(`${worker.name} is still running or has queued input. Wait for it to finish before release.`);
        }
        return result(cleanupWorker(db, threadId)?.state ?? worker.state, true);
      };
      if (workerIsRunning(thread) || thread.queuedMessageCount > 0) return pending();
      if (!current()) return result(worker.state, false);
      if (await archiveAffectsOtherThreads(threadId, signal)) {
        const fresh = current();
        if (!fresh) return result(worker.state, false);
        const issue = `${worker.name} has related threads that BB would also archive. Tavern left the threads open.`;
        blocked(fresh, issue);
        if (mode === "manual") throw new Error(issue);
        return result(fresh.state, false);
      }
      if (worker.placementRule !== null) {
        const issue = await placedCheckoutIssue(bb, thread, worker.name, signal);
        const fresh = current();
        if (!fresh) return result(worker.state, false);
        if (issue) {
          blocked(fresh, issue);
          if (mode === "manual") throw new Error(issue);
          return result(fresh.state, false);
        }
      }
      // Check again after the cascade and checkout reads: a turn may have started or been queued in the meantime.
      const latest = await loadThread(threadId, signal);
      if (!current()) return result(worker.state, false);
      if (latest && (workerIsRunning(latest) || latest.queuedMessageCount > 0 || latest.environmentId !== thread.environmentId)) return pending();
      markReleased();
      if (latest) {
        const archived = await bb.sdk.threads.archive({ threadId });
        if (!archived.archivedThreadIds.includes(threadId)) return result("released", true);
        const why = mode === "finished" ? " (finished, nothing kept it)" : "";
        appendHistory(db, { questId: worker.questId, at: now(), kind: "worker-archived",
          detail: { threadId, text: `Tavern archived ${worker.name}${why}.` } });
      }
      markHandled();
      return result("released", false);
    } finally {
      releasing.delete(threadId);
    }
  }

  async function checkPlacedQuest(questId: QuestId) {
    const workers = cleanupCandidates(db, questId).filter(worker => worker.placementRule !== null);
    const checks = await Promise.all(workers.map(async worker => {
      const thread = await loadThread(worker.threadId);
      if (!thread) return null;
      if (workerIsRunning(thread) || thread.queuedMessageCount > 0) {
        return `${worker.name} is still running or has queued input. Wait for it to finish before release.`;
      }
      const issue = await placedCheckoutIssue(bb, thread, worker.name);
      if (issue) blocked(cleanupWorker(db, worker.threadId) ?? worker, issue);
      return issue;
    }));
    const issue = checks.find(Boolean);
    if (issue) throw new Error(issue);
    return new Set(workers.map(({ threadId }) => threadId));
  }

  function checkNewPlacedWorker(questId: QuestId, checked: ReadonlySet<ThreadId>) {
    if (cleanupCandidates(db, questId).some(worker => worker.placementRule !== null && !checked.has(worker.threadId))) {
      throw new Error("Another placed worker joined. Try again so Tavern can check its checkout.");
    }
  }

  async function releaseQuest(questId: QuestId, newlyReleased: readonly ThreadId[] = []) {
    const stop = new Set(newlyReleased);
    for (const worker of cleanupCandidates(db, questId)) {
      try { await release(worker.threadId, stop.has(worker.threadId) ? "quest ended" : "previously released"); }
      catch (error) { bb.log.warn(`Tavern will retry releasing a worker from the ended quest (${(error as Error)?.name ?? "error"}).`); }
    }
  }

  async function sweep(signal?: AbortSignal) {
    const at = now();
    for (const worker of cleanupCandidates(db)) {
      if (signal?.aborted) return;
      const { threadId } = worker;
      if (releasing.has(threadId) || worker.retryAt !== null && worker.retryAt > at) continue;
      try {
        if (worker.ending || worker.state === "released") {
          await release(threadId, worker.state === "released" ? "previously released" : "quest ended", undefined, signal);
          continue;
        }
        const thread = stillFinished(worker) ? await loadThread(threadId, signal) : null;
        const idle = thread && !workerIsRunning(thread) && thread.queuedMessageCount === 0;
        const fresh = cleanupWorker(db, threadId);
        if (signal?.aborted || !fresh || releasing.has(threadId) || fresh.archiveHandledAt !== null) continue;
        if (!idle || !stillFinished(fresh)) {
          if (fresh.finishedAt !== null && db.transaction(() => resetWorkerFinish(db, threadId)).immediate()) changed?.();
        } else if (fresh.finishedAt === null) {
          db.transaction(() => {
            db.prepare("UPDATE workers SET finished_at = ? WHERE thread_id = ?").run(at, threadId);
            enqueueWake(db, { id: finishNotice(threadId, at), questId: fresh.questId, kind: "decision-notice",
              event: `${fresh.name} finished and nothing keeps it. Release it, or keep it with a reason if you'll reuse it.` }, at);
          }).immediate();
          changed?.();
        } else if (graceEnded(fresh)) {
          await release(threadId, "finished", undefined, signal);
        }
      } catch (error) {
        if (!signal?.aborted) bb.log.warn(`Tavern could not check a worker for cleanup (${(error as Error)?.name ?? "error"}).`);
      }
    }
  }

  function retention(thread: Thread, worker: CleanupWorker) {
    const facts = workerFacts(db, worker);
    return workerRetention({ ...facts, running: workerIsRunning(thread), queued: facts.queued || thread.queuedMessageCount > 0,
      archiveIssue: worker.archiveIssue !== null }, now()) ?? "Finished";
  }

  async function observeArchive(threadId: ThreadId) {
    if (cleanupWorker(db, threadId)) await release(threadId, "archive observed");
  }

  return { keep, release, checkPlacedQuest, checkNewPlacedWorker, releaseQuest, sweep, retention, observeArchive };
}

export type WorkerLifecycle = ReturnType<typeof createWorkerLifecycle>;
