import { z } from "zod";
import { PLAN_SECTIONS } from "../../core/plan.ts";
import { directive } from "./tavern-ask.ts";
import type { QuestService } from "../quests.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerPlanTool(registry: ReturnType<typeof createToolRegistry>, quests?: QuestService) {
  registry.register("plan", ["questKeeper", "homeKeeper"], {
    description: "Set or remove one plan item by section and id. Read the ledger's plan for changeCount; pass it as basedOn. Deliverables are claims until verified.",
    parameters: z.strictObject({
      basedOn: z.number().int().min(0), section: z.enum(PLAN_SECTIONS), id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
      text: z.string().optional(), remove: z.boolean().optional(),
    }),
    async execute(change, { threadId }) {
      if (!quests) throw new Error("Tavern quests are not loaded.");
      const result = await quests.plan(threadId, change);
      return result.ask ? directive(result.ask) : JSON.stringify(result);
    },
  });
}
