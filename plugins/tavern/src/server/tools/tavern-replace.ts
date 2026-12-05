import { z } from "zod";
import type { QuestId } from "../../core/ids.ts";
import type { Home } from "../home.ts";
import type { createToolRegistry } from "./registry.ts";
import { directive } from "./tavern-ask.ts";

export function registerReplaceTool(registry: ReturnType<typeof createToolRegistry>, home?: Home) {
  registry.register("replace", ["homeKeeper"], {
    description: "Replace a failed, retired or requesting Keeper. A healthy replacement needs the user's yes. Show the returned directive on its own line.",
    parameters: z.strictObject({ questId: z.string().regex(/^qst_.+$/), reason: z.string().trim().min(1) }),
    async execute({ questId, reason }, { threadId }) {
      if (!home) throw new Error("Tavern home is not loaded.");
      const result = await home.replaceWork(threadId, questId as QuestId, reason);
      return "version" in result ? directive(result) : JSON.stringify(result);
    },
  });
}
