import type { BbPluginApi } from "@get-bb/plugin-sdk";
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

export async function runOutbox(sweep: () => Promise<void>, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    await sweep();
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, SWEEP_MS);
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}

type Send = BbPluginApi["sdk"]["threads"]["send"];

export async function sweepOutbox(
  db: Database, send: Send, identity: PluginIdentity, now: () => number = Date.now, signal?: AbortSignal,
  warn?: (message: string) => void, wakeBytes = Number(DEFAULT_WAKE_BYTES), homeFailed?: (threadId: ThreadId) => boolean,
  workerStanding?: (threadId: ThreadId, signal?: AbortSignal) => Promise<string | undefined>,
  readyForTick?: (threadId: ThreadId, signal?: AbortSignal) => Promise<boolean>,
  forgeWorkerLive?: (threadId: ThreadId, signal?: AbortSignal) => Promise<boolean>,
  receiptChanged?: (threadId: ThreadId) => void,
): Promise<void> {
  const home = readHome(db)?.questId;
  const held = (id: QuestId) => deliveryHeld(db, id) || !!readSpendHold(db, id);
  async function deliver(id: string) {
    let row = readDelivery(db, id);
    if (!row || row.state !== "pending" || row.notBefore > now() || held(row.questId)) return;
    const forge = row.kind === "forge";
    const fallback = () => db.prepare("UPDATE outbox SET target_thread_id = NULL WHERE id = ? AND state = 'pending'").run(id);
    if (forge && row.threadId) {
      try {
        if (memberFailed(db, row.threadId) || forgeWorkerLive && !await forgeWorkerLive(row.threadId, signal)) fallback();
      } catch (error) {
        const status = error instanceof Error && "status" in error ? error.status : undefined;
        if (status !== 404 && status !== 410) throw error;
        fallback();
      }
      if (signal?.aborted) return;
      row = readDelivery(db, id);
      if (!row || row.state !== "pending" || held(row.questId)) return;
    }
    const resolve = (delivery: typeof row) => delivery.threadId ?? readSlot(db, delivery.questId)?.threadId;
    const threadId = resolve(row);
    if (threadId && (readKeeperHandoff(db, threadId) || homeFailed?.(threadId) ||
        row.threadId === null && readQuest(db, row.questId)?.kind === "outpost" && memberFailed(db, threadId))) return;
    const retargeted = () => {
      const current = readDelivery(db, id);
      return !current || current.state !== "pending" || resolve(current) !== threadId;
    };
    const memberWake = row.kind === "wake";
    const { questId } = row;
    const wakeHeld = () => (memberWake || forge || row.kind === "probe-change" || row.kind === "outpost-quest") && readQuest(db, questId)?.state !== "open" ||
      memberWake && !!threadId && memberFailed(db, threadId);
    if (wakeHeld()) return;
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
      if (!threadId) throw new Error("Keeper slot has no holder");
      if (row.kind === "tell" && row.threadId !== null && Buffer.byteLength(event) > wakeEventBytes(identity, row.questId, wakeBytes)) {
        throw Object.assign(new Error(`Worker tell no longer fits the ${wakeBytes} bytes wake limit.`), { status: 422 });
      }
      const standing = row.threadId && !directNotice ? await workerStanding?.(threadId, signal) : undefined;
      const tick = memberWake ? scheduledTick(db, id) : undefined;
      const expired = () => tick?.deadline != null && now() > tick.deadline;
      if (tick && (expired() || (readyForTick && !await readyForTick(threadId, signal)) || expired())) return;
      if (signal?.aborted || retargeted() || held(row.questId) || wakeHeld()) return;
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
      if (retargeted()) return;
      const at = now();
      const status = error instanceof Error && "status" in error ? error.status : undefined;
      const retiredTarget = row.threadId !== null && (status === 404 || status === 410);
      if (forge && retiredTarget) { fallback(); return; }
      if (status === 400 || status === 422 || retiredTarget) {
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
        const delay = SWEEP_MS * (row.attempts + 1);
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
    if (label) receiptChanged?.(threadId);
  }
  for (const id of dueDeliveries(db, now())) {
    if (signal?.aborted) return;
    try { await deliver(id); } catch (error) {
      if (!warn) throw error;
      warn(`Tavern could not process delivery ${id} (${(error as Error)?.name ?? "error"})`);
    }
  }
}
