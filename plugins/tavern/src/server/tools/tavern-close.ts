import { z } from "zod";
import type { QuestService } from "../quests.ts";
import type { createToolRegistry } from "./registry.ts";

import { closeFields } from "../../core/work.ts";
import { directive } from "./tavern-ask.ts";

export { closeFields };

export function registerCloseTool(registry: ReturnType<typeof createToolRegistry>, quests?: QuestService) {
  registry.register("close", ["questKeeper"], {
    description: "Request close. Give a verdict or work item ID, or 'not met', for each done-when. Show the returned ask directive verbatim.",
    parameters: z.strictObject({ ...closeFields, drop: z.boolean().optional() }),
    async execute({ drop, ...claims }, { threadId }) {
      if (!quests) throw new Error("Tavern quests are not loaded.");
      const result = await quests.requestClose(threadId, drop ? { dropped: claims.summary } : claims);
      return result && "id" in result ? directive(result) : JSON.stringify(result ?? { state: "open" });
    },
  });
}
