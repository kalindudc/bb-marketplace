import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { SETTINGS_CATALOG } from "../core/settings.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { withinBytes } from "../core/text.ts";
import { DEFAULT_WAKE_BYTES, formatWakePacket, wakeEventBytes, wakeHeader } from "../agents/wake.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { Database } from "../store/db.ts";
import { readAsk } from "../store/asks.ts";
import { appendHistory } from "../store/history.ts";
import { markHomeQuestStarts, unnotedQuestStarts } from "../store/home-quests.ts";
import { dueDeliveries, forgeDeliveryReviewers, readDelivery, reportDeliveryNames } from "../store/outbox.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readKeeperHandoff, readSlot } from "../store/slots.ts";
import { readSpendHold } from "../store/spend.ts";
import { deferRoundForTell, finishScheduledWake, scheduledTick } from "../store/wakes.ts";
import { readHome, readQuest } from "../store/quests.ts";
import { readWork } from "../store/work.ts";
import { memberFailed } from "./wakes.ts";
import { ravenWakeMarker } from "./ravens/turns.ts";
import { formatDeliveryReceipt, formatForgeReceipt, recordReceipt } from "./receipts.ts";
import { sendAgentMessage, type ThreadSend } from "./agent-message.ts";

export const SWEEP_MS = 5_000;

export function createOutboxPacer() {
  const deadlines = new Set<number>();
  let reschedule: (() => void) | undefined;
  return {
    wakeAt(at: number) { deadlines.add(at); reschedule?.(); },
    beforeSweep() {
      const at = Date.now();
      for (const due of deadlines) if (due <= at) deadlines.delete(due);
    },
    wait(signal: AbortSignal) {
      return new Promise<void>(resolve => {
        const nextSweep = Date.now() + SWEEP_MS;
        let timer: ReturnType<typeof setTimeout>;
        const finish = () => {
          clearTimeout(timer);
          reschedule = undefined;
          signal.removeEventListener("abort", finish);
          resolve();
        };
        reschedule = () => {
          clearTimeout(timer);
          let next = nextSweep;
          for (const due of deadlines) next = Math.min(next, due);
          timer = setTimeout(finish, Math.max(0, next - Date.now()));
        };
        signal.addEventListener("abort", finish, { once: true });
        reschedule();
      });
    },
  };
}

export async function runOutbox(sweep: () => Promise<void>, signal: AbortSignal, pacer = createOutboxPacer()): Promise<void> {
  while (!signal.aborted) {
    pacer.beforeSweep();
    await sweep();
    if (!signal.aborted) await pacer.wait(signal);
  }
}

type Get = BbPluginApi["sdk"]["threads"]["get"];
type Delivery = NonNullable<ReturnType<typeof readDelivery>>;
const targetOf = (db: Database, row: Delivery) => row.threadId ?? readSlot(db, row.questId)?.threadId;
const httpStatus = (error: unknown) => error instanceof Error && "status" in error ? error.status : undefined;

function targetRefusal(error: unknown) {
  const status = httpStatus(error);
  if (status === 404 || status === 410) return "Thread no longer exists.";
  if (status !== 409 || !(error instanceof Error) || !("code" in error) || !("body" in error)) return;
  const reason = (error.body as { details?: { reason?: string } } | null)?.details?.reason;
  if (error.code === "thread_not_writable" && (reason === "archived" || reason === "deleted")) return `Thread is ${reason}.`;
  if ((error.code === "thread_environment_unavailable" || error.code === "host_unavailable") && reason === "destroyed")
    return "The thread's environment or host was removed.";
}

function holdDelivery(db: Database, row: Delivery, threadId: ThreadId | undefined, reason: string, at: number, attempted = false) {
  db.transaction(() => {
    const current = readDelivery(db, row.id);
    if (current?.state !== "pending" || targetOf(db, current) !== threadId) return;
    const open = readQuest(db, row.questId)?.state === "open";
    db.prepare("UPDATE outbox SET state = ?, attempts = attempts + ? WHERE id = ?")
      .run(open ? "held" : "cancelled", +attempted, row.id);
    if (open) appendHistory(db, { questId: row.questId, at, kind: "delivery-held", detail: { id: row.id, threadId, reason } });
  }).immediate();
}

function targetCheck(get: Get, signal?: AbortSignal) {
  const checks = new Map<ThreadId, Promise<string | undefined>>();
  return (threadId: ThreadId) => {
    let check = checks.get(threadId);
    if (!check) {
      check = get({ threadId, signal }).then(thread => thread.deletedAt !== null ? "Thread is deleted."
        : thread.archivedAt !== null ? "Thread is archived." : undefined)
        .catch((error: unknown) => {
          const reason = targetRefusal(error);
          if (reason) return reason;
          throw error;
        });
      checks.set(threadId, check);
    }
    return check;
  };
}

export async function sweepStuckDeliveries(db: Database, get: Get, at: number, ceilingMs: number, signal?: AbortSignal,
  warn?: (message: string) => void) {
  const check = targetCheck(get, signal);
  const retried = db.prepare<[], string>(`SELECT id FROM outbox WHERE state = 'pending' AND attempts > 0
    AND kind NOT IN ('ask-default', 'ask-effect')`).pluck().all();
  for (const id of retried) {
    if (signal?.aborted) return;
    const row = readDelivery(db, id);
    if (row?.state !== "pending") continue;
    if (readQuest(db, row.questId)?.state !== "open") {
      db.prepare("UPDATE outbox SET state = 'cancelled' WHERE id = ?").run(id);
      continue;
    }
    const threadId = targetOf(db, row);
    db.prepare("UPDATE outbox SET not_before = MIN(not_before, ?) WHERE id = ?").run(at + ceilingMs, id);
    try {
      const reason = threadId ? await check(threadId) : "The quest has no Keeper.";
      if (reason && !signal?.aborted) holdDelivery(db, row, threadId, reason, at);
    } catch (error) {
      if (!warn) throw error;
      if (!signal?.aborted) warn(`Tavern could not check the target of delivery ${id}.`);
    }
  }
}

export async function sweepOutbox(
  db: Database, send: ThreadSend, identity: PluginIdentity, now: () => number = Date.now, signal?: AbortSignal,
  warn?: (message: string) => void, wakeBytes = Number(DEFAULT_WAKE_BYTES), homeFailed?: (threadId: ThreadId) => boolean,
  workerStanding?: (threadId: ThreadId, signal?: AbortSignal) => Promise<string | undefined>,
  readyForTick?: (threadId: ThreadId, signal?: AbortSignal) => Promise<boolean>,
  options?: { get?: Get; retryCeilingMs?: number; receiptChanged?: (threadId: ThreadId) => void },
): Promise<void> {
  const check = options?.get && targetCheck(options.get, signal);
  const retryCeiling = options?.retryCeilingMs ?? SETTINGS_CATALOG.deliveryRetryCeilingMinutes.default * 60_000;
  const home = readHome(db)?.questId;
  const held = (id: QuestId) => deliveryHeld(db, id) || !!readSpendHold(db, id);
  const sendsByTarget = new Map<ThreadId, string[]>();
  for (const id of dueDeliveries(db, now())) {
    const row = readDelivery(db, id)!;
    if (held(row.questId)) continue;
    if (row.questId === home && row.kind === "answer" && id.startsWith("ask-answer:")) {
      const askId = id.slice("ask-answer:".length);
      if (readDelivery(db, `ask-effect:${askId}`)?.state === "pending" &&
          readAsk(db, askId)?.effect?.kind === "home-quest-close") continue;
    }
    const target = targetOf(db, row);
    if (!target) {
      holdDelivery(db, row, target, "The quest has no Keeper.", now());
      continue;
    }
    const ids = sendsByTarget.get(target);
    if (ids) ids.push(id);
    else sendsByTarget.set(target, [id]);
  }

  function failure(row: Delivery, threadId: ThreadId, error: unknown) {
    const at = now();
    const retired = targetRefusal(error);
    const status = httpStatus(error);
    if (retired) {
      holdDelivery(db, row, threadId, retired, at, true);
    } else if (status === 400 || status === 422) {
      db.transaction(() => {
        const changed = db.prepare("UPDATE outbox SET state = 'failed', attempts = attempts + 1 WHERE id = ? AND state = 'pending'").run(row.id);
        if (!changed.changes) return;
        if (row.kind === "wake") finishScheduledWake(db, row.id, false, at);
        appendHistory(db, { questId: row.questId, at, kind: "delivery-failed",
          detail: { id: row.id, threadId, error: error instanceof Error ? error.message : String(error) } });
      }).immediate();
    } else {
      const delay = Math.min(retryCeiling, SWEEP_MS * (row.attempts + 1));
      db.transaction(() => {
        const retry = db.prepare("UPDATE outbox SET not_before = ?, attempts = attempts + 1 WHERE id = ? AND state = 'pending'").run(at + delay, row.id);
        if (retry.changes) appendHistory(db, { questId: row.questId, at, kind: "delivery-retry", detail: { id: row.id, threadId } });
      }).immediate();
    }
  }

  function reportError(id: string, error: unknown) {
    if (!warn) throw error;
    warn(`Tavern could not process delivery ${id} (${(error as Error)?.name ?? "error"})`);
  }

  for (const [threadId, ids] of sendsByTarget) {
    const sameTarget = (row: Delivery) => {
      const current = readDelivery(db, row.id);
      return current?.state === "pending" && targetOf(db, current) === threadId;
    };
    const deferred = (row: Delivery) => {
      const closed = readQuest(db, row.questId)?.state !== "open";
      return (row.kind === "wake" || row.kind === "forge" || row.kind === "probe-change" || row.kind === "outpost-quest") && closed ||
        (row.kind === "wake" || row.threadId === null && readQuest(db, row.questId)?.kind === "outpost") && memberFailed(db, threadId) ||
        readKeeperHandoff(db, threadId) || homeFailed?.(threadId);
    };
    const eligible = (row: Delivery) => !signal?.aborted && sameTarget(row) && !held(row.questId) && !deferred(row);
    const workerTell = (row: Delivery) => row.kind === "tell" && row.threadId !== null;
    const direct = (row: Delivery) => row.kind === "ask-refusal" || row.kind === "decision-notice";

    function prepare(row: Delivery, prior: { quiet: boolean; homeNote: boolean }) {
      const { id, questId, kind } = row;
      const forge = kind === "forge";
      const quiet = !prior.quiet && !direct(row) && kind !== "wake" && !forge && row.threadId === null ? db.prepare<[QuestId], { threadId: ThreadId; at: number }>(`
        SELECT thread_id AS threadId, quiet_at AS at FROM worker_activity
        WHERE quest_id = ? AND quiet_at IS NOT NULL ORDER BY quiet_at, thread_id
      `).all(questId) : [];
      const looseEnds = quiet.length
        ? withinBytes(`Quiet (no report) on ${quiet.length} worker${quiet.length === 1 ? "" : "s"}: ${quiet.map(({ threadId }) => threadId).join(", ")}.`, 400)
        : "";
      const item = forge && row.foldKey ? readWork(db, questId, row.foldKey) : undefined;
      const event = item ? `Forge event on ${item.id} (${item.url}), unverified, approves nothing:\n` +
        `Full text: ${identity.toolPrefix}ledger (section: "forge", query: "${item.id}").\n${row.event}`
        : looseEnds ? `${looseEnds}\n${row.event}` : row.event;
      const wake = kind === "wake" ? db.prepare<[string], { note: string; at: number }>("SELECT note, created_at AS at FROM wakes WHERE delivery_id = ?").get(id) : undefined;
      const label = forge ? formatForgeReceipt(forgeDeliveryReviewers(db, id), item?.id)
        : formatDeliveryReceipt(kind, wake?.note ?? "", kind === "report" ? reportDeliveryNames(db, id, questId) : [], wake?.at);
      let homeNoteThrough: number | undefined;
      // A batch answer carries every part the user submitted, so it is never clipped.
      const fullAnswer = kind === "answer" && !!readAsk(db, id.slice("ask-answer:".length))?.answer?.batch;
      let packet = fullAnswer ? event : withinBytes(event, wakeBytes);
      if (!direct(row)) {
        const eventBytes = wakeEventBytes(identity, questId, wakeBytes);
        if (workerTell(row) && Buffer.byteLength(event) > eventBytes) {
          throw Object.assign(new Error(`Worker tell no longer fits the ${wakeBytes} bytes wake limit.`), { status: 422 });
        }
        let payload = event;
        const metadata = ravenWakeMarker(db, row);
        if (!prior.homeNote && home === questId && readSlot(db, questId)?.threadId === threadId) {
          const { count, through } = unnotedQuestStarts(db, questId);
          const note = `\nquest-started: ${count} ${count === 1 ? "quest" : "quests"} started outside home.`;
          if (count && Buffer.byteLength(payload + note + (metadata ? metadata + "\n\n" : "")) <= eventBytes) {
            payload += note;
            homeNoteThrough = through;
          }
        }
        packet = fullAnswer ? [payload, wakeHeader(identity, questId), metadata].filter(Boolean).join("\n\n")
          : formatWakePacket(identity, questId, payload, wakeBytes, undefined, metadata);
      }
      return { row, packet, quiet, homeNoteThrough, label: label ?? "Tavern delivered an update" };
    }

    type Prepared = ReturnType<typeof prepare>;
    let batch: Prepared[] = [];
    let bytes = 0;
    const includes = { quiet: false, homeNote: false };
    async function flush() {
      const pending = batch;
      batch = [];
      bytes = 0;
      includes.quiet = includes.homeNote = false;
      if (!pending.length) return;
      const withStanding = pending.some(({ row }) => row.threadId && !direct(row));
      let standing: string | undefined;
      let sent: Awaited<ReturnType<ThreadSend>>;
      let at: number;
      let parts: string[];
      try {
        standing = withStanding ? await workerStanding?.(threadId, signal) : undefined;
        const hasTick = pending.some(({ row }) => row.kind === "wake" && scheduledTick(db, row.id));
        const tickReady = !hasTick || !readyForTick || await readyForTick(threadId, signal);
        const hasTell = pending.some(({ row }) => workerTell(row) && eligible(row));
        const outgoing = pending.filter(({ row }) => {
          if (!eligible(row)) return false;
          const tick = row.kind === "wake" ? scheduledTick(db, row.id) : undefined;
          return !tick || tickReady && (tick.deadline === null || now() <= tick.deadline) && !(hasTell && row.id.startsWith("wake:round:"));
        });
        if (!outgoing.length) return;
        pending.splice(0, pending.length, ...outgoing);
        parts = pending.map(({ packet }) => packet);
        // Remote worker standing has its own budget and goes with the burst once.
        if (standing) parts[parts.length - 1] += "\n\n" + standing;
        at = now();
        sent = await sendAgentMessage(send, threadId, parts, () => {
          const at = now();
          for (const { row } of pending) appendHistory(db, { questId: row.questId, at, kind: "delivery-steer-fallback",
            detail: { id: row.id, threadId } });
        });
      } catch (error) {
        for (const { row } of pending) if (!signal?.aborted && sameTarget(row)) {
          try { failure(row, threadId, error); } catch (failed) { reportError(row.id, failed); }
        }
        return;
      }
      const messageSequence = sent.delivery === "sent" ? sent.messageSequence : null;
      const packet = parts.join("\n\n");
      const written = new Map<QuestId, string[]>();
      for (const { row, label, quiet, homeNoteThrough } of pending) {
        if (!sameTarget(row)) continue;
        try {
          db.transaction(() => {
            db.prepare(`UPDATE outbox SET state = 'sent', attempts = attempts + 1,
              payload = CASE WHEN kind IN ('report', 'forge') THEN '' ELSE payload END
              WHERE id = ? AND state = 'pending'`).run(row.id);
            recordReceipt(db, { key: `delivery:${row.id}`, threadId, label, at, packet, seq: messageSequence, agentOnly: true });
            if (row.kind === "wake") finishScheduledWake(db, row.id, true, now());
            if (workerTell(row)) deferRoundForTell(db, threadId, at);
            if (homeNoteThrough !== undefined) markHomeQuestStarts(db, row.questId, "noted_through", homeNoteThrough);
            const clear = db.prepare("UPDATE worker_activity SET quiet_at = NULL WHERE thread_id = ? AND quiet_at = ?");
            for (const notice of quiet) clear.run(notice.threadId, notice.at);
          }).immediate();
          const ids = written.get(row.questId);
          if (ids) ids.push(row.id);
          else written.set(row.questId, [row.id]);
        } catch (error) { reportError(row.id, error); }
      }
      for (const [questId, ids] of written) if (ids.length > 1) {
        appendHistory(db, { questId, at, kind: "delivery-sent", detail: { ids, delivery: sent.delivery } });
      }
      options?.receiptChanged?.(threadId);
    }

    for (const id of ids) {
      if (signal?.aborted) return;
      const row = readDelivery(db, id);
      if (!row || !sameTarget(row) || held(row.questId) || row.notBefore > now()) continue;
      try {
        const tick = row.kind === "wake" && scheduledTick(db, id);
        if (tick || deferred(row)) {
          const unavailable = await check?.(threadId);
          if (signal?.aborted || !sameTarget(row) || held(row.questId)) continue;
          if (unavailable) {
            holdDelivery(db, row, threadId, unavailable, now());
            continue;
          }
          if (deferred(row) || tick && (tick.deadline !== null && now() > tick.deadline ||
              readyForTick && !await readyForTick(threadId, signal))) continue;
        }
        if (!eligible(row)) continue;
      } catch (error) {
        if (!signal?.aborted && sameTarget(row)) {
          try { failure(row, threadId, error); } catch (failed) { reportError(id, failed); }
        }
        continue;
      }

      const packetForRow = () => {
        try { return prepare(row, includes); }
        catch (error) {
          try { failure(row, threadId, error); } catch (failed) { reportError(id, failed); }
        }
      };
      let next = packetForRow();
      if (!next) continue;
      if (batch.length && bytes + 2 + Buffer.byteLength(next.packet) > wakeBytes) {
        await flush();
        if (!eligible(row)) continue;
        next = packetForRow();
        if (!next) continue;
      }
      bytes += (batch.length ? 2 : 0) + Buffer.byteLength(next.packet);
      includes.quiet ||= next.quiet.length > 0;
      includes.homeNote ||= next.homeNoteThrough !== undefined;
      batch.push(next);
    }
    await flush();
  }
}
