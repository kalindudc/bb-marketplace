import { z } from "zod";
import { noteTitle } from "../../core/notes.ts";
import { PLAN_SECTIONS } from "../../core/plan.ts";
import { directive } from "./tavern-ask.ts";
import type { QuestService } from "../quests.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerPlanTool(registry: ReturnType<typeof createToolRegistry>, quests?: QuestService) {
  registry.register("plan", ["questKeeper", "homeKeeper"], {
    description: "Set or remove one plan item by section and id. Pass the ledger changeCount as basedOn. For outposts, edit charter instructions as text or propose ownership as JSON.",
    parameters: z.strictObject({
      basedOn: z.number().int().min(0), section: z.enum([...PLAN_SECTIONS, "charter"]), id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
      text: z.string().optional(), title: noteTitle.optional(), remove: z.boolean().optional(),
    }),
    async execute(change, { threadId }) {
      if (!quests) throw new Error("Tavern quests are not loaded.");
      const result = change.section === "charter"
        ? await quests.editCharter(threadId, change)
        : await quests.plan(threadId, { ...change, section: change.section });
      return result.ask ? directive(result.ask) : JSON.stringify(result);
    },
  });
}
