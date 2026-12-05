import { z } from "zod";

export const KEEPER_NOTE_OWNER = "keeper";

export const isWorkingState = (key: string) => /^working-state(?:[._-]|$)/.test(key);
export const noteKind = z.enum(["finding", "decision", "howto", "status", "scratch"]);
export const noteKey = z.string().regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/, "Use lowercase letters and numbers separated by dots, underscores or dashes.");
export const noteTitle = z.string().trim().min(1).refine(value => !/[\r\n]/.test(value), "Use a one-line title.");
export const noteUrl = z.url({ protocol: /^https?$/ });
export const noteRef = z.strictObject({ questId: z.string().startsWith("qst_"), owner: z.string().min(1), key: noteKey });
export const noteMetadata = noteRef.extend({
  title: noteTitle, kind: noteKind, localOnly: z.boolean(),
  url: noteUrl.nullable(), externalId: z.string().min(1).nullable(), updated: z.number(),
});
export type NoteMetadata = z.output<typeof noteMetadata>;
export type NoteKind = z.output<typeof noteKind>;
export type NoteAuthor = { threadId: string; role: string; name: string };
export type NewNote = { key: string; title: string; kind: NoteKind; text: string };

export function notesTag(questId: string) {
  return `notes:${questId}`;
}
