import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { wakeHeader } from "../../agents/wake.ts";
import type { PluginIdentity } from "../../plugin-id.ts";
import type { Settings } from "../../core/settings.ts";
import { readAsk } from "../../store/asks.ts";
import type { Database } from "../../store/db.ts";
import { readDelivery } from "../../store/outbox.ts";
import { deliveryHeld } from "../../store/pause.ts";
import { ravenOfferForAsk } from "../../store/raven-asks.ts";
import { readRaven } from "../../store/ravens.ts";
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
  if (readAsk(db, askId)?.answer?.surface !== "slack") return;
  const offer = ravenOfferForAsk(db, askId);
  if (offer) return readRaven(db, offer.ravenId);
}

const marker = "Raven conversation wake: ";
export function ravenWakeMarker(db: Database, row: Delivery) {
  if (wakeRaven(db, row)?.thread) return `${marker}${row.id}`;
}

export function observeRavenTurns(bb: BbPluginApi, db: Database, replies: RavenReplies, settings: () => Readonly<Settings>,
  source: () => string, now: () => number, warn: (message: string) => void, identity: PluginIdentity) {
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
      const [accepted, request] = await list({ ...scope, beforeSeq: String(completed.seq), limit: "2",
        types: ["turn/input/accepted", "client/turn/requested"] });
      if (accepted?.type !== "turn/input/accepted" || request?.type !== "client/turn/requested" ||
          accepted.scope.kind !== "turn" || completed.scope.turnId !== accepted.scope.turnId ||
          request.data.requestId !== accepted.data.clientRequestId) return;

      const byRaven = new Map<string, { raven: NonNullable<ReturnType<typeof wakeRaven>>; id: string }>();
      let mixed = false;
      const header = wakeHeader(identity, owner.questId) + "\n\n";
      for (const block of request.data.input) {
        // The marker follows Tavern's ledger pointer in both old and new packets.
        const packet = block.type === "text" ? block.text : "";
        const embedded = packet.lastIndexOf("\n\n" + header);
        const start = embedded >= 0 ? embedded + 2 : packet.startsWith(header) ? 0 : -1;
        const line = start < 0 ? "" : packet.slice(start + header.length).split("\n", 1)[0];
        const id = line && line.startsWith(marker) ? line.slice(marker.length) : "";
        const row = id ? readDelivery(db, id) : undefined;
        const raven = row && row.questId === owner.questId && row.notBefore > cutoff &&
          (row.state === "sent" || row.state === "pending") && wakeRaven(db, row);
        if (!raven || !raven.thread || raven.origin !== "reader" || raven.source !== source()) { mixed = true; continue; }
        if (!byRaven.has(raven.id)) byRaven.set(raven.id, { raven, id });
      }
      if (!byRaven.size) return;

      let body = "", threadUrl: string | null = null, messageSeq: number | undefined;
      if (!mixed && byRaven.size === 1 && lastAssistantText) {
        const items = await list({ ...scope, types: ["item/completed"], afterSeq: String(accepted.seq), beforeSeq: String(completed.seq) });
        const turnId = completed.scope.turnId;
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
      for (const { raven, id } of byRaven.values()) {
        if (raven.source !== source() || !replies.claimKeeperReply(raven, { id, startedAt: request.createdAt })) continue;
        try {
          const { sent } = await replies.reply(raven.id, raven, body, { bounded: true, keeper: { name: slot.name, threadUrl }, sender: thread.id });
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
