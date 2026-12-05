import { z } from "zod";
import { keeperReview } from "../../core/ask.ts";
import type { Authority } from "../guard/route.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerGrantTool(registry: ReturnType<typeof createToolRegistry>, authority?: Authority): void {
  registry.register("grant", ["homeKeeper", "questKeeper", "ranger", "smith", "warden", "wanderer"], {
    description: "Request by digest or inspect by id. For your own production hold send review (change, why, undo). Assigned approvers decide by id with a check or cite a typed messageId.",
    parameters: z.strictObject({
      digest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
      id: z.string().optional(),
      decision: z.enum(["approve", "decline", "escalate"]).optional(),
      check: z.string().optional(),
      review: keeperReview.optional(),
      messageId: z.string().optional(),
    }),
    execute({ digest, id, decision, check, review, messageId }, { threadId }) {
      if (!authority) throw new Error("Tavern authority is not loaded.");
      if (digest && !id && !decision && check === undefined) return JSON.stringify(authority.request(threadId, digest, messageId, review));
      if (id && !digest && !decision && review && check === undefined && messageId === undefined) return JSON.stringify(authority.review(threadId, id, review));
      if (review) throw new Error("Supply review with only a digest or id.");
      if (id && !digest && decision) return JSON.stringify(authority.decide(threadId, id, decision, check, messageId));
      if (id && !digest && !decision && check === undefined && messageId === undefined) return authority.inspect(threadId, id);
      throw new Error("Use digest to request a hold, or id to inspect or decide it.");
    },
  });
}
