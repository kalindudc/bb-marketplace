import { createHash } from "node:crypto";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "./db.ts";

const RETENTION_MS = 24 * 60 * 60 * 1000;

export interface TypedMessage {
  rowId: string;
  text: string;
  digest: string;
  at: number;
  lastAssistantText: string | null;
}

export function readTypedMessage(db: Database, threadId: ThreadId, rowId: string, now: number): TypedMessage | undefined {
  return db.prepare<[ThreadId, string, number, number], TypedMessage>(`
    SELECT row_id AS rowId, text, digest, at, last_assistant_text AS lastAssistantText
    FROM typed_messages WHERE thread_id = ? AND row_id = ? AND at > ? AND at <= ?
  `).get(threadId, rowId, now - RETENTION_MS, now);
}

export function newestTypedMessage(db: Database, threadId: ThreadId, now: number): TypedMessage | undefined {
  return db.prepare<[ThreadId, number, number], TypedMessage>(`
    SELECT row_id AS rowId, text, digest, at, last_assistant_text AS lastAssistantText
    FROM typed_messages WHERE thread_id = ? AND at > ? AND at <= ? ORDER BY at DESC, rowid DESC LIMIT 1
  `).get(threadId, now - RETENTION_MS, now);
}

export function recordDispatchRows(
  db: Database, questId: QuestId, threadId: ThreadId, now: number,
  record: (seen: (rowId: string) => boolean, write: (
    rowId: string, at: number, candidate?: {text: string; lastAssistantText: string | null},
  ) => boolean) => void,
): void {
  db.transaction(() => {
    const cutoff = now - RETENTION_MS;
    db.prepare("DELETE FROM seen_dispatch_rows WHERE at <= ?").run(cutoff);
    const lookup = db.prepare("SELECT 1 FROM seen_dispatch_rows WHERE thread_id = ? AND row_id = ?");
    const mark = db.prepare(`
      INSERT INTO seen_dispatch_rows (quest_id, thread_id, row_id, at) VALUES (?, ?, ?, ?)
      ON CONFLICT (thread_id, row_id) DO NOTHING
    `);
    const insert = db.prepare(`
      INSERT INTO typed_messages (quest_id, thread_id, row_id, at, text, digest, last_assistant_text)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    record((rowId) => lookup.get(threadId, rowId) !== undefined, (rowId, at, candidate) => {
      if (at <= cutoff || at > now || !mark.run(questId, threadId, rowId, at).changes) return false;
      if (candidate) {
        const digest = createHash("sha256").update(candidate.text.trim()).digest("hex");
        insert.run(questId, threadId, rowId, at, candidate.text, digest, candidate.lastAssistantText);
      }
      return true;
    });
  })();
}
