import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { bbTurns } from "../../scripts/trace-keeper-turns.ts";

export async function until<T>(label: string, read: () => T | Promise<T>, accept: (value: T) => boolean = Boolean, ms = 45_000, pollMs = 500): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  do {
    const value = await read();
    if (accept(value)) return value as NonNullable<T>;
    await setTimeout(pollMs);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

export function turnTable(db: DatabaseSync, host: DatabaseSync, questId: string, thread: string, role: string, since = 0) {
  const turns = bbTurns(host, thread).filter(row => row.at >= since);
  assert(turns.length, `Missing bb turn log for ${thread}`);
  const causes = new Set<string>();
  const outbox = db.prepare(`SELECT o.id, o.kind, o.payload, o.not_before, r.packet_hash, r.thread_id AS recipient
    FROM outbox o LEFT JOIN transcript_receipts r ON r.id = 'delivery:' || o.id
    WHERE o.quest_id = ? AND o.state = 'sent' AND o.kind NOT IN ('ask-effect', 'ask-default')
      AND (o.target_thread_id = ? OR (o.target_thread_id IS NULL AND ? <> 'Smith'))`)
    .all(questId, thread, role);
  return turns.map(({ at, turn, request, source, origin, text }, index) => {
    const hash = createHash("sha256").update(text.trim()).digest("hex");
    let cause: string | undefined;
    if (index === 0 && (source === "spawn" || !source)) {
      const receipt = db.prepare(`SELECT id, kind FROM history WHERE quest_id = ?
        AND kind IN ('worker-hired', 'quest-started', 'home-started') AND json_extract(detail, '$.threadId') = ?`).get(questId, thread);
      if (receipt) cause = `message/${receipt.kind}: ${receipt.id}`;
    }
    if (!cause && text.startsWith(`Tavern quest ${questId}.`) && (!origin || ["tavern", "tavern-lab"].includes(origin))) {
      const matches = outbox.filter(row => !causes.has(`outbox/${row.kind}: ${row.id}`) && Number(row.not_before) <= at &&
        (row.packet_hash ? row.recipient === thread && row.packet_hash === hash :
          typeof row.payload === "string" && !!row.payload && text.includes(row.payload)));
      if (matches.length === 1) cause = `outbox/${matches[0].kind}: ${matches[0].id}`;
    }
    if (!cause && request && !origin && text.trim() && !text.startsWith(`Tavern quest ${questId}.`) &&
        (source === "tell" || (index === 0 && source === "spawn"))) cause = `message: ${request}`;
    if (!cause || causes.has(cause)) throw new Error(`Unmatched or duplicate turn: ${JSON.stringify({ thread, turn, request, source, origin, text, cause })}`);
    causes.add(cause);
    return { role, thread, turn, cause };
  });
}
