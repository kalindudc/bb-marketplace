import { z } from "zod";
import type { StatusService } from "../status.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerStatusTool(registry: ReturnType<typeof createToolRegistry>, status?: StatusService) {
  const base = z.strictObject({
    text: z.string().trim().min(1).max(280),
    step: z.string().min(1).optional(),
    minutesLeft: z.number().int().min(1).max(600).optional(),
  });
  registry.register("status", ["questKeeper", "homeKeeper", "ranger", "smith", "warden", "wanderer"], {
    description: "Post a short update mid-turn. Only Keepers on raven quests can send it to Slack.",
    parameters: base.extend({ slack: z.boolean().optional() }),
    execute(params, { threadId, signal }) {
      if (!status) throw new Error("Tavern updates are not loaded.");
      return status.post(threadId, params, signal);
    },
  }, { roles: ["ranger", "smith", "warden", "wanderer"], parameters: base });
}
