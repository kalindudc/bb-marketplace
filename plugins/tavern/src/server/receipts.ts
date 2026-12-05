import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { transcriptTag, type TranscriptReceipt } from "../core/thread-rpc.ts";
import type { Database } from "../store/db.ts";

const fingerprint = (text: string) => createHash("sha256").update(text.trim()).digest("hex");

const hidden = "agent-only:";
type Write = Omit<TranscriptReceipt, "messageId" | "key"> & {
  key: string; threadId: string; messageId?: string; seq?: number | null; packet?: string; agentOnly?: boolean;
};
export function recordReceipt(db: Database, { key, threadId, messageId, seq, packet, label, at, agentOnly }: Write) {
  return db.prepare(`INSERT INTO transcript_receipts (id, thread_id, message_id, message_seq, packet_hash, label, at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(key, threadId, messageId ?? null, seq ?? null,
      packet === undefined || agentOnly && seq != null ? null : (agentOnly ? hidden : "") + fingerprint(packet), label, at).changes === 1;
}

export function readReceipts(db: Database, threadId: string) {
  return db.prepare<[string], TranscriptReceipt>(`SELECT id AS key, message_id AS messageId, label, at FROM transcript_receipts
    WHERE thread_id = ? AND message_id IS NOT NULL ORDER BY at, rowid`).all(threadId)
    .map(({ key, ...line }) => key?.startsWith("act:") ? { key, ...line } : line);
}

const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function formatForgeReceipt(actors: readonly (string | null)[], item?: string) {
  const reviewers = [...new Set(actors.flatMap(actor => actor ? [`@${actor.replace(/^@/, "")}`] : []))];
  const count = actors.length;
  return `Tavern delivered ${count} forge ${count === 1 ? "event" : "events"}${item ? ` on ${item}` : ""}` +
    `${reviewers.length ? ` · review by ${reviewers.join(", ")}` : ""} · unverified`;
}

export function formatDeliveryReceipt(kind: string, note: string, reporters: string[], scheduledAt?: number) {
  if (kind === "answer") return "Tavern delivered your answer";
  if (kind === "wake") return scheduledAt !== undefined ? `Your wake from ${clock(scheduledAt)}`
    : note ? `Woke for: ${note}` : "Tavern delivered a scheduled wake";
  if (kind === "report") {
    const title = reporters.length > 1 ? `Tavern folded ${reporters.length} reports into this wake` : "Tavern delivered a report";
    const names = [...new Set(reporters.filter(Boolean))];
    return [title, ...[names.join(", ")].filter(Boolean)].join(" · ");
  }
}

const unresolved = (db: Database, threadId: string) => db.prepare<[string], { id: string; seq: number | null; hash: string | null; at: number }>(`
  SELECT id, message_seq AS seq, packet_hash AS hash, at FROM transcript_receipts WHERE thread_id = ? AND message_id IS NULL`).all(threadId);

export function observeReceiptTurns(bb: BbPluginApi, db: Database) {
  bb.events.on("thread.idle", ({ thread }) => {
    if (unresolved(db, thread.id).some(row => row.hash !== null || !row.id.startsWith("delivery:"))) {
      bb.rpc.experimental_invalidate([transcriptTag(thread.id)]);
    }
  });
}

export async function resolveDeliveryReceipts(bb: BbPluginApi, db: Database, threadId: string) {
  const rows = unresolved(db, threadId).flatMap(row => row.hash ? [{ ...row, hash: row.hash }] : []);
  if (!rows.length) return;
  const save = db.prepare("UPDATE transcript_receipts SET message_id = ?, message_seq = ? WHERE id = ? AND message_id IS NULL");
  const saveHidden = db.prepare("UPDATE transcript_receipts SET message_seq = ?, packet_hash = NULL WHERE id = ? AND message_seq IS NULL");
  const pending = new Map<string, (typeof rows)[number][]>();
  for (const row of rows) if (row.seq === null) {
    const group = pending.get(row.hash);
    if (group) group.push(row);
    else pending.set(row.hash, [row]);
  }
  const matches = new Map<string, number | null>();
  function match(hash: string, event: { seq: number; createdAt: number }) {
    const group = pending.get(hash);
    if (!group || group.length > 1 && (!hash.startsWith(hidden) || group.some(row => row.at !== group[0].at))) return;
    for (const row of group) if (event.createdAt >= row.at) {
      matches.set(row.id, matches.has(row.id) ? null : event.seq);
    }
  }
  try {
    if (pending.size) {
      const floor = rows.reduce((oldest, row) => Math.min(oldest, row.at), Infinity);
      let beforeSeq: string | undefined;
      for (;;) {
        const events = await bb.sdk.threads.events.list({ threadId, beforeSeq, order: "desc", types: ["client/turn/requested"] });
        for (const event of events) {
          if (event.type !== "client/turn/requested" || event.createdAt < floor) continue;
          for (const group of event.data.inputGroups ?? [event.data.input]) {
            if (group.length && group.every(block => block.type === "text" && block.visibility === "agent-only")) {
              match(hidden + fingerprint(group.map(block => block.type === "text" ? block.text : "").join("\n\n")), event);
            } else {
              for (const block of group) if (block.type === "text" && block.visibility !== "agent-only") {
                match(fingerprint(block.text), event);
              }
            }
          }
        }
        const last = events.at(-1);
        if (!last || last.createdAt < floor || String(last.seq) === beforeSeq) break;
        beforeSeq = String(last.seq);
      }
    }
    for (const row of rows) {
      const seq = row.seq ?? matches.get(row.id);
      if (seq == null) continue;
      if (row.hash.startsWith(hidden)) {
        saveHidden.run(seq, row.id);
        continue;
      }
      try {
        const { message, after } = await bb.sdk.threads.message({ threadId, seq, after: 20 });
        const found = [message, ...after].filter(message => message.role === "user" && message.messageSeq === seq && fingerprint(message.text) === row.hash);
        if (found.length === 1) save.run(found[0].id, seq, row.id);
      } catch (error) {
        if (!(error instanceof Error && "status" in error && (error.status === 404 || error.status === 410))) throw error;
      }
    }
  } catch {
    bb.log.warn(`Tavern could not match a delivery receipt in ${threadId}.`);
  }
}

export function formatActReceipt(kind: string, consent: "words" | "reply" | "card" | "keeper", approvedAt: number, usedAt: number) {
  const approval = consent === "words" ? "your message" : consent === "reply" ? "your reply" : consent === "card" ? "your decision" : "the Keeper";
  const title = kind === "send" ? "Tavern let this send run once" : "Tavern let this command run once";
  return `${title} · approved by ${approval} at ${clock(approvedAt)} · used ${clock(usedAt)}`;
}

export async function resolveActReceipts(db: Database, threadId: string, anchors: (times: number[]) => Promise<Map<number, string>>) {
  const rows = unresolved(db, threadId).filter(row => row.id.startsWith("act:") || row.id.startsWith("own:"));
  if (!rows.length) return;
  const ids = await anchors(rows.map(row => row.at));
  const save = db.prepare("UPDATE transcript_receipts SET message_id = ? WHERE id = ? AND message_id IS NULL");
  for (const row of rows) {
    const id = ids.get(row.at);
    if (id) save.run(id, row.id);
  }
}

export function recordSlackMessage(bb: BbPluginApi, db: Database, threadId: string, messageId: string, at: number, reason?: string) {
  if (recordReceipt(db, { key: `relay:${threadId}:${messageId}:${reason ?? "reply"}`, threadId, messageId,
    label: reason ? `Sent to Slack · ${reason}` : "Sent to Slack", at })) {
    bb.rpc.experimental_invalidate([transcriptTag(threadId)]);
  }
}

export async function recordRelay(bb: BbPluginApi, db: Database, threadId: string, seq: number, turnId: string, text: string, at: number) {
  try {
    const { rows } = await bb.sdk.threads.timeline({ threadId, includeNestedRows: "false" });
    const message = rows.reverse().find(row => row.kind === "conversation" && row.role === "assistant" &&
      row.turnId === turnId && row.sourceSeqEnd === seq && row.text === text);
    if (message) recordSlackMessage(bb, db, threadId, message.id, at);
  } catch {
    bb.log.warn(`Tavern could not place the Slack receipt in ${threadId}.`);
  }
}
