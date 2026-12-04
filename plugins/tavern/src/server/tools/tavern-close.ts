import { z } from "zod";
import type { QuestService } from "../quests.ts";
import type { createToolRegistry } from "./registry.ts";

const text = z.string().trim().min(1);
export const closeFields = {
  summary: text, doneWhen: z.array(z.strictObject({ id: text, evidence: text })), notDone: text,
};

export function registerCloseTool(registry: ReturnType<typeof createToolRegistry>, quests?: QuestService) {
  registry.register("close", ["questKeeper"], {
    description: "Close your quest. Give a summary, evidence or 'not met' for each done-when id, and what was not done (or 'Nothing').",
    parameters: z.strictObject(closeFields),
    async execute(claims, { threadId }) {
      if (!quests) throw new Error("Tavern quests are not loaded.");
      return JSON.stringify(await quests.close(quests.keeperQuest(threadId), claims));
    },
  });
}
