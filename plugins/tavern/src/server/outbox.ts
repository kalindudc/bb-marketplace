import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { formatWakePacket } from "../agents/wake.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { dueDeliveries, readDelivery } from "../store/outbox.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readSlot } from "../store/slots.ts";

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
  warn?: (message: string) => void,
): Promise<void> {
  async function deliver(id: string) {
    const row = readDelivery(db, id);
    if (!row || row.state !== "pending" || row.notBefore > now() || deliveryHeld(db, row.questId)) return;
    const threadId = row.threadId ?? readSlot(db, row.questId)?.threadId;
    try {
      if (!threadId) throw new Error("Keeper slot has no holder");
      await send({
        threadId, mode: "queue-if-active",
        input: [{ type: "text", text: formatWakePacket(identity, row.questId, row.event), mentions: [] }],
      });
    } catch (error) {
      const at = now();
      const status = error instanceof Error && "status" in error ? error.status : undefined;
      const retiredTarget = row.threadId !== null && (status === 404 || status === 410);
      if (status === 400 || status === 422 || retiredTarget) {
        db.transaction(() => {
          db.prepare("UPDATE outbox SET state = 'failed', attempts = attempts + 1 WHERE id = ?").run(id);
          appendHistory(db, {
            questId: row.questId, at, kind: "delivery-failed",
            detail: { id, threadId, error: error instanceof Error ? error.message : String(error) },
          });
        }).immediate();
      } else {
        const delay = SWEEP_MS * (row.attempts + 1);
        db.prepare("UPDATE outbox SET not_before = ?, attempts = attempts + 1 WHERE id = ?").run(at + delay, id);
      }
      return;
    }
    // Keep this outside the send catch: a local write failure is not a host refusal.
    db.prepare("UPDATE outbox SET state = 'sent', attempts = attempts + 1 WHERE id = ?").run(id);
  }
  for (const id of dueDeliveries(db, now())) {
    if (signal?.aborted) return;
    try { await deliver(id); } catch (error) {
      if (!warn) throw error;
      warn(`Tavern could not process delivery ${id} (${(error as Error)?.name ?? "error"})`);
    }
  }
}
