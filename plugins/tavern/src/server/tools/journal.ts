import { z } from "zod";
import { evidenceKinds, journalActions, journalOrder, JournalRefusal, progress } from "../../core/journal.ts";
import type { QuestId, ThreadId } from "../../core/ids.ts";
import type { JournalStore } from "../../store/journal.ts";
import type { AgentRole } from "../../agents/budget.ts";
import type { createToolRegistry } from "./registry.ts";

const parameters = z.strictObject({
  action: z.enum(journalActions),
  id: z.string().optional(),
  text: z.string().optional(),
  parent: z.string().nullable().optional(),
  owner: z.string().nullable().optional(),
  before: z.string().nullable().optional(),
  all: z.boolean().optional(),
  evidence: z.array(z.strictObject({
    kind: z.enum(evidenceKinds), ref: z.string(), detail: z.string().optional(), exitCode: z.int().optional(),
  })).optional(),
});

type Inputs = z.input<typeof parameters>;
const fields = {
  add: ["text", "parent", "owner"], start: ["id", "owner"], done: ["id", "evidence"],
  block: ["id", "text"], reopen: ["id"], note: ["id", "text"], update: ["id", "text", "owner"],
  move: ["id", "parent", "before"], delete: ["id"], clear: ["all"], list: [], get: ["id"], undo: [],
} as const satisfies Record<Inputs["action"], (keyof Inputs)[]>;

export type JournalTools = {
  store: JournalStore;
  questOf(threadId: ThreadId): QuestId | undefined;
  ownerIdleSince(owner: ThreadId): Promise<number | undefined>;
};

export function registerJournalTool(
  registry: ReturnType<typeof createToolRegistry>, roles: AgentRole[], journal?: JournalTools,
) {
  registry.register("journal", roles, {
    description: "Manage this thread's checklist. See the journal skill.",
    parameters,
    async execute({ action, ...input }, { threadId }) {
      if (!journal) throw new Error("Tavern journal is not loaded.");
      try {
        const allowed: readonly string[] = fields[action];
        const extra = Object.keys(input).find((key) => !allowed.includes(key));
        if (extra) throw new JournalRefusal(`Remove ${extra}; it is not a field for ${action}.`);
        if (allowed.includes("id") && !input.id) throw new JournalRefusal(`Provide id for ${action}. Use list to find it.`);
        const { id, text, owner, before, parent, all, evidence } = input;
        if ((action === "add" || action === "note" || action === "block") && text === undefined) {
          throw new JournalRefusal(`Provide text for ${action}.`);
        }
        for (const [key, value] of [["parent", parent], ["before", before], ["owner", owner]] as const) {
          if (value !== undefined && value !== null && (!value.trim() || value.length > 128)) {
            throw new JournalRefusal(`Provide a valid ${key} id, or use null.`);
          }
        }
        const { store } = journal;
        if (action === "list" || action === "get") {
          const records = store.view(threadId);
          const state = progress(records);
          if (action === "get") {
            const entry = records.find((item) => item.id === id);
            if (!entry) throw new JournalRefusal("Entry not found. Use list for current ids.");
            return JSON.stringify({ progress: state, entry });
          }
          const entries = journalOrder(records).map(({ id, text, status, parent, owner, evidence }) => ({
            id, text: text.length > 80 ? text.slice(0, 79) + "…" : text, status, parent,
            ...(owner ? { owner } : {}), ...(evidence.length ? { evidence: evidence.length } : {}),
          }));
          return JSON.stringify({ progress: state, entries });
        }
        const result = () => progress(store.read(threadId));
        if (action === "undo") {
          store.undo(threadId);
          return JSON.stringify({ progress: result() });
        }
        if (action === "update" && text === undefined && owner === undefined) {
          throw new JournalRefusal("Provide text or owner for update.");
        }
        const idleSince = owner && owner !== threadId ? await journal.ownerIdleSince(owner) : undefined;
        const quest = journal.questOf(threadId);
        if (action === "add") {
          const added = store.add(threadId, { text: text!, owner, parent }, quest, idleSince);
          return JSON.stringify({ id: added, progress: result() });
        }
        if (action === "clear") store.change(threadId, { action, all }, quest);
        else switch (action) {
          case "start": store.change(threadId, { action, id: id!, owner }, quest, idleSince); break;
          case "done": store.change(threadId, { action, id: id!, evidence }, quest); break;
          case "note": case "block": store.change(threadId, { action, id: id!, text: text! }, quest); break;
          case "update": store.change(threadId, { action, id: id!, text, owner }, quest, idleSince); break;
          case "move": store.change(threadId, { action, id: id!, parent, before }, quest); break;
          case "delete": case "reopen": store.change(threadId, { action, id: id! }, quest); break;
        }
        return JSON.stringify({ progress: result() });
      } catch (error) {
        if (!(error instanceof JournalRefusal)) throw error;
        return { content: [{ type: "text", text: error.message }], isError: true };
      }
    },
  });
}
