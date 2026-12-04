import { z } from "zod";
import type { Authority } from "../guard/route.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerGrantTool(registry: ReturnType<typeof createToolRegistry>, authority?: Authority): void {
  registry.register("grant", ["homeKeeper", "questKeeper", "ranger", "smith", "warden", "wanderer"], {
    description: "Request a hold with digest, or inspect by id. Assigned approvers decide by id with a check (act, target, safety and undo) or cite a typed messageId.",
    parameters: z.strictObject({
      digest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
      id: z.string().optional(),
      decision: z.enum(["approve", "decline", "escalate"]).optional(),
      check: z.string().optional(),
      messageId: z.string().optional(),
    }),
    execute({ digest, id, decision, check, messageId }, { threadId }) {
      if (!authority) throw new Error("Tavern authority is not loaded.");
      if (digest && !id && !decision && check === undefined) return JSON.stringify(authority.request(threadId, digest, messageId));
      if (id && !digest && decision) return JSON.stringify(authority.decide(threadId, id, decision, check, messageId));
      if (id && !digest && !decision && check === undefined && messageId === undefined) return authority.inspect(threadId, id);
      throw new Error("Use digest to request a hold, or id to inspect or decide it.");
    },
  });
}
