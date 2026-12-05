import { z } from "zod";
import type { QuestId } from "../../core/ids.ts";
import { questName } from "../../core/quest-name.ts";
import { ravenId } from "../../core/raven.ts";
import type { Home } from "../home.ts";
import type { createToolRegistry } from "./registry.ts";
import { directive } from "./tavern-ask.ts";

const text = z.string().trim().min(1);

export function registerStartTool(registry: ReturnType<typeof createToolRegistry>, home?: Home) {
  registry.register("start", ["homeKeeper"], {
    description: "Start a quest with goal or propose an outpost with charter. Both accept name and projectId. Only a quest takes outpostId or ravenId. Show an outpost proposal's directive on its own line.",
    parameters: z.strictObject({ goal: text.optional(), name: questName.optional().describe("Short quest or outpost name: plain words, at most 32 characters"), charter: text.optional().describe("Standing instructions or JSON object with instructions, paths, links, projects and probes."), projectId: text.optional(),
      outpostId: z.string().regex(/^qst_.+$/).optional(), ravenId: z.string().regex(ravenId).optional() }),
    async execute(input, { threadId }) {
      if (!home) throw new Error("Tavern home is not loaded.");
      const result = await home.startWork(threadId, { ...input, outpostId: input.outpostId as QuestId | undefined });
      return "quest" in result ? JSON.stringify(result) : directive(result);
    },
  });
}
