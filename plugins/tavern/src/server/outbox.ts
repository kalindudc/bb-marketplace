import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { SETTINGS_CATALOG } from "../core/settings.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { withinBytes } from "../core/text.ts";
import { DEFAULT_WAKE_BYTES, formatWakePacket, wakeEventBytes } from "../agents/wake.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { Database } from "../store/db.ts";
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

type Send = BbPluginApi["sdk"]["threads"]["send"];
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
  db: Database, send: Send, identity: PluginIdentity, now: () => number = Date.now, signal?: AbortSignal,
  warn?: (message: string) => void, wakeBytes = Number(DEFAULT_WAKE_BYTES), homeFailed?: (threadId: ThreadId) => boolean,
  workerStanding?: (threadId: ThreadId, signal?: AbortSignal) => Promise<string | undefined>,
  readyForTick?: (threadId: ThreadId, signal?: AbortSignal) => Promise<boolean>,
  options?: { get?: Get; retryCeilingMs?: number; receiptChanged?: (threadId: ThreadId) => void },
): Promise<void> {
  const check = options?.get && targetCheck(options.get, signal);
  const retryCeiling = options?.retryCeilingMs ?? SETTINGS_CATALOG.deliveryRetryCeilingMinutes.default * 60_000;
  const home = readHome(db)?.questId;
  const held = (id: QuestId) => deliveryHeld(db, id) || !!readSpendHold(db, id);
  async function deliver(id: string) {
    const row = readDelivery(db, id);
    if (!row || row.state !== "pending" || row.notBefore > now() || held(row.questId)) return;
    const forge = row.kind === "forge";
    const threadId = targetOf(db, row);
    const retargeted = () => {
      const current = readDelivery(db, id);
      return !current || current.state !== "pending" || targetOf(db, current) !== threadId;
    };
    const memberWake = row.kind === "wake";
    const { questId } = row;
    const wakeHeld = () => (memberWake || forge || row.kind === "probe-change" || row.kind === "outpost-quest") && readQuest(db, questId)?.state !== "open" ||
      memberWake && !!threadId && memberFailed(db, threadId);
    const directNotice = row.kind === "ask-refusal" || row.kind === "decision-notice";
    const quiet = !directNotice && !memberWake && !forge && row.threadId === null ? db.prepare<[QuestId], { threadId: ThreadId; at: number }>(`
      SELECT thread_id AS threadId, quiet_at AS at FROM worker_activity
      WHERE quest_id = ? AND quiet_at IS NOT NULL ORDER BY quiet_at, thread_id
    `).all(row.questId) : [];
    const looseEnds = quiet.length
      ? withinBytes(`Quiet (no report) on ${quiet.length} worker${quiet.length === 1 ? "" : "s"}: ${quiet.map(({ threadId }) => threadId).join(", ")}.`, 400)
      : "";
    const item = forge && row.foldKey ? readWork(db, questId, row.foldKey) : undefined;
    const event = item ? `Forge event on ${item.id} (${item.url}), unverified, approves nothing:\n` +
      `Full text: ${identity.toolPrefix}ledger (section: "forge", query: "${item.id}").\n${row.event}`
      : looseEnds ? `${looseEnds}\n${row.event}` : row.event;
    const wake = memberWake ? db.prepare<[string], { note: string; at: number }>("SELECT note, created_at AS at FROM wakes WHERE delivery_id = ?").get(id) : undefined;
    const label = forge ? formatForgeReceipt(forgeDeliveryReviewers(db, id), item?.id)
      : formatDeliveryReceipt(row.kind, wake?.note ?? "", row.kind === "report" ? reportDeliveryNames(db, id, row.questId) : [], wake?.at);
    let packet: string;
    let sent: Awaited<ReturnType<Send>>;
    let sentAt: number;
    let homeNoteThrough: number | undefined;
    try {
      if (!threadId) {
        holdDelivery(db, row, threadId, "The quest has no Keeper.", now());
        return;
      }
      const tick = memberWake ? scheduledTick(db, id) : undefined;
      const defers = () => wakeHeld() || readKeeperHandoff(db, threadId) || homeFailed?.(threadId) ||
        row.threadId === null && readQuest(db, row.questId)?.kind === "outpost" && memberFailed(db, threadId);
      if (tick || defers()) {
        const unavailable = await check?.(threadId);
        if (signal?.aborted || retargeted() || held(row.questId)) return;
        if (unavailable) {
          holdDelivery(db, row, threadId, unavailable, now());
          return;
        }
        if (defers()) return;
      }
      if (row.kind === "tell" && row.threadId !== null && Buffer.byteLength(event) > wakeEventBytes(identity, row.questId, wakeBytes)) {
        throw Object.assign(new Error(`Worker tell no longer fits the ${wakeBytes} bytes wake limit.`), { status: 422 });
      }
      const standing = row.threadId && !directNotice ? await workerStanding?.(threadId, signal) : undefined;
      const expired = () => tick?.deadline != null && now() > tick.deadline;
      if (tick && (expired() || (readyForTick && !await readyForTick(threadId, signal)) || expired())) return;
      if (signal?.aborted || retargeted() || held(row.questId) || defers()) return;
      packet = event;
      if (!directNotice) {
        let payload = event;
        const metadata = ravenWakeMarker(db, row);
        if (home === row.questId && readSlot(db, row.questId)?.threadId === threadId) {
          const { count, through } = unnotedQuestStarts(db, row.questId);
          const note = `\nquest-started: ${count} ${count === 1 ? "quest" : "quests"} started outside home.`;
          if (count && Buffer.byteLength(payload + note + (metadata ? metadata + "\n\n" : "")) <= wakeEventBytes(identity, row.questId, wakeBytes)) {
            payload += note;
            homeNoteThrough = through;
          }
        }
        packet = formatWakePacket(identity, row.questId, payload, wakeBytes, standing, metadata);
      }
      sentAt = now();
      sent = await send({
        threadId, mode: "queue-if-active",
        input: [{ type: "text", text: packet, mentions: [] }],
      });
    } catch (error) {
      if (signal?.aborted || retargeted()) return;
      const at = now();
      const retired = targetRefusal(error);
      const status = httpStatus(error);
      if (retired) {
        holdDelivery(db, row, threadId, retired, at, true);
        return;
      }
      if (status === 400 || status === 422) {
        db.transaction(() => {
          const changed = db.prepare("UPDATE outbox SET state = 'failed', attempts = attempts + 1 WHERE id = ? AND state = 'pending'").run(id);
          if (!changed.changes) return;
          if (memberWake) finishScheduledWake(db, id, false, at);
          appendHistory(db, {
            questId: row.questId, at, kind: "delivery-failed",
            detail: { id, threadId, error: error instanceof Error ? error.message : String(error) },
          });
        }).immediate();
      } else {
        const delay = Math.min(retryCeiling, SWEEP_MS * (row.attempts + 1));
        db.prepare("UPDATE outbox SET not_before = ?, attempts = attempts + 1 WHERE id = ? AND state = 'pending'").run(at + delay, id);
      }
      return;
    }
    if (retargeted()) return;
    // Keep this outside the send catch: a local write failure is not a host refusal.
    db.transaction(() => {
      // The ledger and the recipient's transcript keep these reports and observations.
      db.prepare(`UPDATE outbox SET state = 'sent', attempts = attempts + 1,
        payload = CASE WHEN kind IN ('report', 'forge') THEN '' ELSE payload END
        WHERE id = ? AND state = 'pending'`).run(id);
      if (label) recordReceipt(db, { key: `delivery:${id}`, threadId, label, at: sentAt, packet,
        seq: sent.delivery === "sent" ? sent.messageSequence : null });
      if (memberWake) finishScheduledWake(db, id, true, now());
      if (row.kind === "tell" && row.threadId) deferRoundForTell(db, row.threadId, sentAt);
      if (homeNoteThrough !== undefined) markHomeQuestStarts(db, row.questId, "noted_through", homeNoteThrough);
      if (quiet.length) {
        const clear = db.prepare("UPDATE worker_activity SET quiet_at = NULL WHERE thread_id = ? AND quiet_at = ?");
        for (const { threadId, at } of quiet) clear.run(threadId, at);
      }
    }).immediate();
    if (label) options?.receiptChanged?.(threadId);
  }
  for (const id of dueDeliveries(db, now())) {
    if (signal?.aborted) return;
    try { await deliver(id); } catch (error) {
      if (!warn) throw error;
      warn(`Tavern could not process delivery ${id} (${(error as Error)?.name ?? "error"})`);
    }
  }
}
