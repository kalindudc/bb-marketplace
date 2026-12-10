import { z } from "zod";
import type { QuestId } from "../../core/ids.ts";
import type { Home } from "../home.ts";
import type { Workers } from "../workers.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerTellTool(registry: ReturnType<typeof createToolRegistry>, workers?: Workers, home?: Home) {
  registry.register("tell", ["questKeeper", "homeKeeper"], {
    description: "Send to a worker by threadId, to the home with to: home (optional replaceMe), or by questId from home or an outpost to its linked quest. After a fix, tell the same Warden with recheck: true instead of hiring another.",
    parameters: z.strictObject({ threadId: z.string().min(1).optional(), message: z.string().trim().min(1),
      to: z.literal("home").optional(), replaceMe: z.boolean().optional(), questId: z.string().regex(/^qst_.+$/).optional(), recheck: z.literal(true).optional(), from: z.array(z.uuid()).optional() }),
    execute({ threadId: worker, message, to, replaceMe, questId, recheck, from }, { threadId }) {
      if (!worker && !recheck && !from && Boolean(to) !== Boolean(questId) && (replaceMe === undefined || to)) {
        if (!home) throw new Error("Tavern home is not loaded.");
        return home.tell(threadId, message, (questId as QuestId | undefined) ?? to!, replaceMe);
      }
      if (!worker || to || questId || replaceMe !== undefined) throw new Error("Give exactly one destination.");
      if (!workers) throw new Error("Tavern workers are not loaded.");
      return workers.tell(threadId, worker, message, recheck, from);
    },
  });
}
