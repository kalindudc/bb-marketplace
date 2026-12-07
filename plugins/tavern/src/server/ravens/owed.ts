import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../../core/ids.ts";
import type { Settings } from "../../core/settings.ts";
import type { PluginIdentity } from "../../plugin-id.ts";
import type { Database } from "../../store/db.ts";
import { readDelivery } from "../../store/outbox.ts";
import { deliveryHeld, readGlobalPause } from "../../store/pause.ts";
import { readQuest } from "../../store/quests.ts";
import { pendingOwed, reportOwed, retryAt, unreportedOwed, type Owed } from "../../store/raven-owed.ts";
import { readRaven, ravenPending, type Raven } from "../../store/ravens.ts";
import { readSlot } from "../../store/slots.ts";
import type { RavenReplies } from "./reply.ts";
import { limits } from "./settings.ts";

export function createOwedReplies(bb: BbPluginApi, db: Database, identity: PluginIdentity, replies: RavenReplies,
  settings: () => Readonly<Settings>, source: () => string, home: () => QuestId | undefined, now: () => number,
  warn: (message: string) => void, failed?: (thread: ThreadId | undefined, body: string) => void) {
  const handoff = (row: Owed, raven: Raven) => row.kind === "arrival" ? raven.questId ?? home() : row.target ?? undefined;
  const homeFailed = db.prepare("SELECT 1 FROM thread_failures WHERE thread_id = ? AND final = 1");

  async function post(row: Owed, raven: Raven) {
    const target = handoff(row, raven);
    const slot = target && readSlot(db, target);
    const options = { bounded: true, fallback: true, owed: { itemId: row.itemId }, heldFor: target };
    const send = (outcome: string, more: Parameters<RavenReplies["reply"]>[3] = {}) =>
      replies.reply(raven.id, raven, { outcome }, { ...options, ...more });
    if (row.response) return send(row.response);
    if (row.kind === "arrival") {
      const quest = raven.questId && readQuest(db, raven.questId);
      if (raven.outcome === "routed" && quest) {
        const base = bb.server.experimental_appUrl ?? bb.server.loopbackBaseUrl;
        const url = new URL(`/plugins/${encodeURIComponent(identity.pluginId)}/tavern/quest/${encodeURIComponent(quest.questId)}`, base).href;
        return send(slot ? `Routed to ${slot.name} (quest "${quest.name}").` : `Routed to the quest "${quest.name}".`,
          { quest: { title: quest.name, url } });
      }
      if (raven.outcome === "set aside") {
        const reason = raven.reason ?? "The home Keeper decided not to take this on.";
        return send(`Set aside: ${reason}${/[.!?]$/.test(reason) ? "" : "."}`,
          { sender: slot ? slot.threadId : undefined });
      }
      if (!slot) return send("Tavern got your raven. The home Keeper is unavailable. Choose Start Home Keeper in the Common room.");
      try {
        const thread = await bb.sdk.threads.get({ threadId: slot.threadId });
        if (thread.archivedAt !== null || thread.deletedAt !== null)
          return send("Tavern got your raven. The home Keeper is unavailable because its thread is gone. Choose Replace Home Keeper in the Common room.");
        if (thread.status === "error" || homeFailed.get(slot.threadId))
          return send("Tavern got your raven. The home Keeper is unavailable because its turn failed. Choose Replace Home Keeper in the Common room.");
        if (thread.status !== "idle" || thread.runtime.displayStatus !== "idle")
          return send("Tavern got your raven. The home Keeper is busy and will pick it up when it is ready.");
      } catch (error) {
        if (error instanceof Error && "status" in error && (error.status === 404 || error.status === 410))
          return send("Tavern got your raven. The home Keeper's thread is gone. Choose Replace Home Keeper in the Common room.");
        return send("Tavern got your raven but could not check the home Keeper. Open the Common room to see what is waiting.");
      }
      return send("Tavern got your raven. It is waiting for the home Keeper to act.");
    }
    if (!slot) return send(row.kind === "answer" ? "Tavern saved your answer. Open Tavern to check the card."
      : "Tavern got your follow-up but there is no Keeper to receive it. Open the Common room to check the home Keeper.");
    const delivery = row.deliveryId && readDelivery(db, row.deliveryId);
    const body = row.kind === "answer" ? `Tavern saved your answer for ${slot.name}.`
      : delivery && delivery.state === "sent" ? `Your follow-up reached ${slot.name}.`
      : delivery && delivery.state === "failed" ? `Tavern could not deliver your follow-up to ${slot.name}. Open the thread to check.`
      : `Your follow-up is waiting for ${slot.name}.`;
    const threadUrl = await replies.threadUrl(slot.threadId).catch(() => null);
    return send(body, { keeper: { name: slot.name, threadUrl } });
  }

  function reportFailures() {
    for (const row of unreportedOwed(db)) {
      const raven = readRaven(db, row.ravenId);
      if (!raven) continue;
      const target = handoff(row, raven);
      if (target && deliveryHeld(db, target)) continue;
      const clean = replies.relayFilter(target);
      const note = clean(raven.line).replace(/\n+/g, " ");
      const reason = clean(row.lastError ?? "Tavern could not confirm delivery.");
      if (!reportOwed(db, row, now())) continue;
      const slot = target && readSlot(db, target);
      failed?.(slot ? slot.threadId : undefined, `Tavern couldn't reply in Slack to your raven "${note}": ${reason} Open the raven in Tavern.`);
    }
  }

  async function sweep(signal: AbortSignal) {
    if (signal.aborted || readGlobalPause(db)) return;
    const key = source(), config = settings();
    if (config.ravenReply) for (const row of pendingOwed(db, key)) {
      if (signal.aborted || readGlobalPause(db) || source() !== key) return;
      const raven = readRaven(db, row.ravenId);
      if (!raven?.thread) continue;
      const target = handoff(row, raven);
      if (target && deliveryHeld(db, target)) continue;
      const grace = row.kind === "arrival" && ravenPending(raven)
        ? config.ravenFoldSeconds * 1000 + Math.max(2 * config.ravenIntervalMs, config.ravenWaitNoticeSeconds * 1000)
        : 2 * config.ravenIntervalMs;
      const at = now();
      if ((!row.backfilled && at < row.since + grace) || at < retryAt(row, limits(config))) continue;
      try { await post(row, raven); }
      catch (error) { warn(error instanceof Error ? error.message : "Could not send a raven reply."); }
    }
    reportFailures();
  }
  return { sweep };
}
