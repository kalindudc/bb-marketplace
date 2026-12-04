import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { journalStatuses, journalOrder, JournalRefusal, progress } from "../core/journal.ts";
import type { JournalStore } from "../store/journal.ts";

export const journalTag = (threadId: string) => `journal:${threadId}`;
const threadId = z.string().min(1).max(128);
const entry = z.strictObject({
  id: z.string(), text: z.string(), parent: z.string().nullable(), owner: threadId.nullable(),
  status: z.enum(journalStatuses), evidence: z.number(), ownerIdleSince: z.number().nullable(),
  lastNote: z.string().nullable(),
});

export const journalRpc = defineRpcContract({
  "journal.get": {
    input: z.strictObject({ threadId, summary: z.literal(true).optional() }),
    output: z.strictObject({ done: z.number(), total: z.number(), blocked: z.number(), entries: z.array(entry) }),
    tags: ({ threadId }) => [journalTag(threadId)],
  },
  "journal.edit": {
    input: z.strictObject({ threadId, id: z.string().regex(/^[a-f0-9]{6,16}$/), action: z.enum(["done", "reopen"]) }),
    output: z.literal(true),
  },
});

export function registerJournalRpc(bb: BbPluginApi, journal: JournalStore) {
  bb.rpc.register(journalRpc, {
    "journal.get": ({ threadId, summary }) => {
      if (summary) {
        const { done, total, blocked } = progress(journal.read(threadId));
        return { done, total, blocked, entries: [] };
      }
      const items = journal.view(threadId);
      const { done, total, blocked } = progress(items);
      const entries = journalOrder(items).map(({ notes, evidence, ...entry }) => ({
        ...entry, evidence: evidence.length, lastNote: notes.split("\n").at(-1) || null,
      }));
      return { done, total, blocked, entries };
    },
    "journal.edit": ({ threadId, id, action }, { experimental_caller }) => {
      if (experimental_caller.kind !== "client") throw new experimental_PluginRpcRefusal({
        code: "forbidden", message: "A plugin cannot edit another thread's journal.",
      });
      try {
        journal.change(threadId, { action, id });
      } catch (error) {
        if (!(error instanceof JournalRefusal)) throw error;
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: error.message });
      }
      return true as const;
    },
  });
}
