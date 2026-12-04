import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { closed, evidenceKinds, journalStatuses, journalOrder, JournalRefusal, progress } from "../core/journal.ts";
import type { JournalStore } from "../store/journal.ts";

export const journalTag = (threadId: string) => `journal:${threadId}`;
const threadId = z.string().min(1).max(128);
const id = z.string().regex(/^[a-f0-9]{6,16}$/);
const text = z.string().min(1).max(1000);
const status = z.enum(journalStatuses);
const at = z.number().nullable();
const entry = z.strictObject({
  id, text: z.string(), parent: id.nullable(), owner: threadId.nullable(), status,
  ownerIdleSince: at, notes: z.string(), createdAt: at, updatedAt: at, doneAt: at, addedByUser: z.boolean(),
  evidence: z.array(z.strictObject({
    kind: z.enum(evidenceKinds), ref: z.string(), detail: z.string().optional(), exitCode: z.int().optional(),
  })),
});
const history = z.strictObject({
  id: z.number(), at, actor: z.enum(["user", "agent", "warden"]),
  action: z.enum(["add", "start", "done", "block", "reopen", "note", "update", "move", "delete", "clear", "undo", "redo", "verdict", "change"]),
  entryIds: z.array(id), title: z.string().nullable(),
});
const counts = { done: z.number(), total: z.number(), blocked: z.number() };
const notebook = z.strictObject({
  ...counts, entries: z.array(entry), history: z.array(history), canUndo: z.boolean(), canRedo: z.boolean(), readOnly: z.boolean(),
  next: z.strictObject({ id, text: z.string(), status }).nullable(),
});
const edit = z.discriminatedUnion("action", [
  z.strictObject({ threadId, action: z.literal("add"), text, parent: id.nullable().optional() }),
  z.strictObject({ threadId, action: z.enum(["start", "done", "reopen", "delete"]), id }),
  z.strictObject({ threadId, action: z.enum(["update", "block", "note"]), id, text }),
  z.strictObject({ threadId, action: z.literal("move"), id, parent: id.nullable().optional(), before: id.nullable().optional() }),
  z.strictObject({ threadId, action: z.literal("undo"), historyId: z.int().optional() }),
  z.strictObject({ threadId, action: z.enum(["redo", "clear"]) }),
]);

export type JournalNotebook = z.infer<typeof notebook>;
export type JournalNotebookEntry = z.infer<typeof entry>;
const previewEntry = entry.pick({ id: true, text: true, status: true });
export type JournalHistory = z.infer<typeof history>;
type WithoutThread<T> = T extends unknown ? Omit<T, "threadId"> : never;
export type JournalEdit = WithoutThread<z.input<typeof edit>>;

export const journalRpc = defineRpcContract({
  "journal.get": {
    input: z.strictObject({ threadId, summary: z.literal(true).optional() }),
    output: z.union([z.strictObject({ ...counts, entries: z.tuple([]) }), notebook]),
    tags: ({ threadId }) => [journalTag(threadId)],
  },
  "journal.preview": {
    input: z.strictObject({ threadId }),
    output: z.strictObject({ ...counts, entries: z.array(previewEntry).max(3), readOnly: z.boolean() }),
    tags: ({ threadId }) => [journalTag(threadId)],
  },
  "journal.edit": { input: edit, output: z.object({ historyId: z.int().nullable() }) },
});

export function registerJournalRpc(bb: BbPluginApi, journal: JournalStore) {
  bb.rpc.register(journalRpc, {
    "journal.get": ({ threadId, summary }) => {
      if (summary) {
        const { done, total, blocked } = progress(journal.read(threadId));
        return { done, total, blocked, entries: [] as [] };
      }
      const data = journal.notebook(threadId);
      return { ...data, ...progress(data.entries), entries: journalOrder(data.entries).map(entry => ({ ...entry, evidence: [...entry.evidence] })) };
    },
    "journal.preview": ({ threadId }) => {
      const { entries, readOnly } = journal.preview(threadId);
      const { done, total, blocked, next } = progress(entries);
      const open = journalOrder(entries).filter((entry) => !closed(entry));
      const ordered = next ? [next, ...open.filter(({ id }) => id !== next.id)] : open;
      return { done, total, blocked, readOnly, entries: ordered.slice(0, 3).map(({ id, text, status }) => ({ id, text, status })) };
    },
    "journal.edit": ({ threadId, ...change }, { experimental_caller }) => {
      if (experimental_caller.kind !== "client") throw new experimental_PluginRpcRefusal({
        code: "forbidden", message: "A plugin cannot edit another thread's journal.",
      });
      try {
        return { historyId: journal.editFromClient(threadId, change) };
      } catch (error) {
        if (!(error instanceof JournalRefusal)) throw error;
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: error.message });
      }
    },
  });
}
