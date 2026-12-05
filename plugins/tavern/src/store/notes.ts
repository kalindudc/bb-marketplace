import type { QuestId } from "../core/ids.ts";
import type { NoteMetadata } from "../core/notes.ts";
import type { Database } from "./db.ts";

export type NoteRecord = Omit<NoteMetadata, "localOnly" | "questId"> & {
  questId: QuestId; localOnly: number; path: string; command: string | null;
  authorThread: string; authorRole: string; authorName: string; bytes: number;
};

const fields = `quest_id AS questId, owner, key, title, kind, path, external_id AS externalId, external_url AS url, command,
  author_thread AS authorThread, author_role AS authorRole, author_name AS authorName, bytes, updated, local_only AS localOnly`;
const order = "ORDER BY updated DESC, owner, key";

export function listNotes(db: Database, questId: QuestId): NoteRecord[] {
  return db.prepare<[QuestId], NoteRecord>(`SELECT ${fields} FROM member_notes WHERE quest_id = ? ${order}`).all(questId);
}

export function getNote(db: Database, questId: QuestId, owner: string, key: string) {
  return db.prepare<[QuestId, string, string], NoteRecord>(`SELECT ${fields} FROM member_notes WHERE quest_id = ? AND owner = ? AND key = ?`)
    .get(questId, owner, key);
}

export function noteTitles(db: Database, questId: QuestId, offset: number, count: number) {
  return db.prepare<[QuestId, number, number], Pick<NoteRecord, "owner" | "key" | "title">>(
    `SELECT owner, key, title FROM member_notes WHERE quest_id = ? ${order} LIMIT ? OFFSET ?`).all(questId, count, offset);
}

export function putNote(db: Database, row: NoteRecord) {
  db.prepare(`INSERT INTO member_notes
    (quest_id, owner, key, title, kind, path, external_id, external_url, command, author_thread, author_role, author_name, bytes, updated, local_only)
    VALUES (@questId, @owner, @key, @title, @kind, @path, @externalId, @url, @command, @authorThread, @authorRole, @authorName, @bytes, @updated, @localOnly)
    ON CONFLICT (quest_id, owner, key) DO UPDATE SET title = excluded.title, kind = excluded.kind, external_id = excluded.external_id,
      external_url = excluded.external_url, command = excluded.command, author_thread = excluded.author_thread, author_role = excluded.author_role,
      author_name = excluded.author_name, bytes = excluded.bytes, updated = excluded.updated, local_only = excluded.local_only`).run(row);
}

export function noteMetadataOf({ questId, owner, key, title, kind, localOnly, url, externalId, updated }: NoteRecord): NoteMetadata {
  return { questId, owner, key, title, kind, localOnly: Boolean(localOnly), url, externalId, updated };
}
