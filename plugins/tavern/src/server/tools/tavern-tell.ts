import { z } from "zod";
import type { Workers } from "../workers.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerTellTool(registry: ReturnType<typeof createToolRegistry>, workers?: Workers) {
  registry.register("tell", ["questKeeper"], {
    description: "Send instructions to one of your workers through the durable quest outbox.",
    parameters: z.strictObject({ threadId: z.string().min(1), message: z.string().trim().min(1) }),
    execute({ threadId: worker, message }, { threadId }) {
      if (!workers) throw new Error("Tavern workers are not loaded.");
      return workers.tell(threadId, worker, message);
    },
  });
}
