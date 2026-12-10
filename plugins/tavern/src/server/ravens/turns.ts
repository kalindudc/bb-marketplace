import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { wakeHeader } from "../../agents/wake.ts";
import type { PluginIdentity } from "../../plugin-id.ts";
import type { Settings } from "../../core/settings.ts";
import { turnFailureReason } from "../../core/standing.ts";
import { statusReminder } from "../../core/status.ts";
import { readAsk } from "../../store/asks.ts";
import type { Database } from "../../store/db.ts";
import { readDelivery } from "../../store/outbox.ts";
import { deliveryHeld } from "../../store/pause.ts";
import { ravenOfferForAsk } from "../../store/raven-asks.ts";
import { readRaven, ravenPending, type Raven } from "../../store/ravens.ts";
import { readSlot } from "../../store/slots.ts";
import { resolveThreadIdentity } from "../identity.ts";
import { recordRelay } from "../receipts.ts";
import type { RavenReplies } from "./reply.ts";
import { RAVEN_HOUR_MS } from "./settings.ts";

type Delivery = NonNullable<ReturnType<typeof readDelivery>>;

function wakeRaven(db: Database, row: Delivery) {
  const followUp = row.kind === "raven-context" && /^Follow-up to raven (\w{4}) /.exec(row.event)?.[1];
  if (followUp) return readRaven(db, followUp);
  if (row.kind !== "answer") return;
  const askId = row.id.slice("ask-answer:".length);
  const ask = readAsk(db, askId);
  if (ask?.answer?.surface !== "slack" || (ask.effect?.kind === "quest-close" && ask.answer.option === 1)) return;
  const offer = ravenOfferForAsk(db, askId);
  if (offer) return readRaven(db, offer.ravenId);
}

const marker = "Raven conversation wake: ";
export function ravenWakeMarker(db: Database, row: Delivery) {
  if (row.kind === "raven" || row.kind === "raven-immediate" || wakeRaven(db, row)?.thread) return `${marker}${row.id}`;
}

function deliveryId(identity: PluginIdentity, questId: Parameters<typeof wakeHeader>[1], packet: string) {
  const header = wakeHeader(identity, questId) + "\n\n";
  const embedded = packet.lastIndexOf("\n\n" + header);
  const start = embedded >= 0 ? embedded + 2 : packet.startsWith(header) ? 0 : -1;
  const line = start < 0 ? "" : packet.slice(start + header.length).split("\n", 1)[0];
  return line.startsWith(marker) ? line.slice(marker.length) : "";
}

export function observeRavenTurns(bb: BbPluginApi, db: Database, replies: RavenReplies, settings: () => Readonly<Settings>,
  source: () => string, now: () => number, warn: (message: string) => void, identity: PluginIdentity,
  notice: (raven: Raven, state: string, body: string) => Promise<void>) {
  const folded = db.prepare<[string, string], string>(`SELECT id FROM outbox
    WHERE id = ? OR fold_parent_id = ? ORDER BY rowid`).pluck();
  bb.events.on("turn.failed", async ({ threadId, requestId, errorInfo, originPluginId }) => {
    if (!settings().ravenReply || originPluginId !== identity.pluginId) return;
    const owner = resolveThreadIdentity(db, threadId);
    if (owner?.job !== "keeper" || owner.state !== "current" || owner.questKind !== "home") return;
    try {
      const [request] = await bb.sdk.threads.events.list({ threadId, order: "desc", limit: "1", types: ["client/turn/requested"] });
      if (request?.type !== "client/turn/requested" || request.data.requestId !== requestId ||
          readSlot(db, owner.questId)?.threadId !== threadId) return;
      const reason = turnFailureReason(errorInfo?.category) ?? "its turn in bb failed";
      for (const block of request.data.input) {
        if (block.type !== "text") continue;
        const id = deliveryId(identity, owner.questId, block.text), row = id && readDelivery(db, id);
        if (!row || row.questId !== owner.questId || row.kind !== "raven" && row.kind !== "raven-immediate") continue;
        for (const item of folded.all(id, id)) {
          const raven = readRaven(db, item.slice("raven-in:".length));
          if (ravenPending(raven)) await notice(raven, "failed",
            `The home Keeper couldn't process this raven: ${reason}. If it stays unavailable, choose Replace Home Keeper in the Common room.`);
        }
      }
    } catch (error) { warn(error instanceof Error ? error.message : "Could not check which raven was in the failed turn."); }
  });
  const recent = db.prepare(`SELECT 1 FROM outbox WHERE quest_id = ? AND not_before > ?
    AND kind IN ('raven-context', 'answer') AND state IN ('pending', 'sent') LIMIT 1`);
  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    if (!settings().ravenReply) return;
    const owner = resolveThreadIdentity(db, thread.id);
    if (owner?.job !== "keeper" || owner.state !== "current" || deliveryHeld(db, owner.questId)) return;
    const cutoff = now() - settings().ravenDedupeHours * RAVEN_HOUR_MS;
    if (!recent.get(owner.questId, cutoff)) return;
    const list = bb.sdk.threads.events.list;
    const scope = { threadId: thread.id, order: "desc" as const };
    try {
      // Another queued turn can start before the idle handler reads the transcript.
      const [completed] = await list({ ...scope, limit: "1", types: ["turn/completed"] });
      if (completed?.type !== "turn/completed" || completed.data.status !== "completed" || completed.scope.kind !== "turn") return;
      const turnId = completed.scope.turnId;
      type Request = Extract<Awaited<ReturnType<typeof list>>[number], { type: "client/turn/requested" }>;
      const accepted = new Map<string, number>();
      const requests: Request[] = [];
      let beforeSeq = String(completed.seq);
      let hasStart = false;
      // A steer can join ordinary work, and an ordinary follow-up can steer into a raven turn.
      // Only relay raw replies when the turn carries one raven and no other context.
      seek: for (;;) {
        const events = await list({ ...scope, beforeSeq, types: ["turn/input/accepted", "client/turn/requested", "turn/completed"] });
        for (const event of events) {
          if (event.type === "turn/completed" || event.createdAt < cutoff) break seek;
          if (event.type === "turn/input/accepted" && event.scope.kind === "turn" && event.scope.turnId === turnId) {
            accepted.set(event.data.clientRequestId, event.seq);
          }
          if (event.type === "client/turn/requested" && accepted.has(event.data.requestId)) {
            requests.push(event);
            if (event.data.target.kind === "new-turn" || event.data.target.kind === "thread-start") {
              hasStart = true;
              break seek;
            }
          }
        }
        const last = events.at(-1);
        if (!last || String(last.seq) === beforeSeq) break;
        beforeSeq = String(last.seq);
      }
      const byRaven = new Map<string, { raven: NonNullable<ReturnType<typeof wakeRaven>>; id: string; startedAt: number }>();
      let mixed = !hasStart || accepted.size !== requests.length;
      // Only Tavern's exact silent reminder carries no extra context.
      const reminder = statusReminder(`${identity.toolPrefix}status`);
      const conversation = requests.filter(({ data }) => {
        const [input] = data.input;
        return !(data.target.kind === "steer" && data.originPluginId === identity.pluginId && data.input.length === 1 &&
          input?.type === "text" && input.visibility === "agent-only" && input.text === reminder);
      });
      for (const request of conversation) for (const block of request.data.input) {
        const id = block.type === "text" && block.visibility === "agent-only"
          ? deliveryId(identity, owner.questId, block.text) : "";
        const row = id ? readDelivery(db, id) : undefined;
        const raven = row && row.questId === owner.questId && row.notBefore > cutoff &&
          (row.state === "sent" || row.state === "pending") && wakeRaven(db, row);
        if (!raven || !raven.thread || raven.origin !== "reader" || raven.source !== source()) { mixed = true; continue; }
        if (!byRaven.has(raven.id)) byRaven.set(raven.id, { raven, id, startedAt: request.createdAt });
      }
      if (!byRaven.size) return;

      let body = "", threadUrl: string | null = null, messageSeq: number | undefined;
      if (!mixed && byRaven.size === 1 && lastAssistantText) {
        const afterSeq = conversation.reduce((latest, request) => Math.max(latest, accepted.get(request.data.requestId)!), 0);
        const items = await list({ ...scope, types: ["item/completed"], afterSeq: String(afterSeq), beforeSeq: String(completed.seq) });
        const final = items.find(row => row.type === "item/completed" && row.scope.kind === "turn" &&
          row.scope.turnId === turnId && row.data.item.type === "agentMessage" && !row.data.item.parentToolCallId && row.data.item.text.trim());
        if (final?.type === "item/completed" && final.data.item.type === "agentMessage" &&
            final.data.item.text === lastAssistantText) {
          body = lastAssistantText.trim();
          messageSeq = final.seq;
        }
      }
      if (!body) {
        body = "Your Keeper finished this turn in bb. Open the thread for details.";
        threadUrl = await replies.threadUrl(thread.id);
      }
      const slot = readSlot(db, owner.questId);
      if (slot?.threadId !== thread.id || deliveryHeld(db, owner.questId) || !settings().ravenReply) return;
      for (const { raven, id, startedAt } of byRaven.values()) {
        if (raven.source !== source() || !replies.claimKeeperReply(raven, { id, startedAt })) continue;
        try {
          const { sent } = await replies.reply(raven.id, raven, { outcome: body }, {
            bounded: true, keeper: { name: slot.name, threadUrl }, sender: thread.id, report: true,
            keeperReply: true, owed: { deliveryId: id },
          });
          if (sent && messageSeq !== undefined && lastAssistantText) {
            await recordRelay(bb, db, thread.id, messageSeq, completed.scope.turnId, lastAssistantText, now());
          }
        } catch (error) { warn(error instanceof Error ? error.message : "Could not relay a raven reply."); }
      }
    } catch (error) {
      warn(error instanceof Error ? error.message : "Could not verify a raven reply.");
    }
  });
}
