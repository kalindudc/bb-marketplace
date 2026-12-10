import { z } from "zod";
import { AGENT_BUDGET, type AgentRole } from "../../agents/budget.ts";
import { wakeConditionKinds } from "../../core/wake.ts";
import type { Wakes } from "../wakes.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerWakeTool(registry: ReturnType<typeof createToolRegistry>, wakes?: Wakes) {
  registry.register("wake", (Object.keys(AGENT_BUDGET.roles) as AgentRole[]).filter(role => role !== "setup"), {
    description: "Schedule or manage wakes.",
    parameters: z.strictObject({
      action: z.enum(["schedule", "list", "cancel"]), at: z.string().optional(), inMinutes: z.number().optional(),
      everyMinutes: z.number().optional(), count: z.number().optional(), until: z.string().optional(), note: z.string().optional(),
      when: z.strictObject({ kind: z.enum(wakeConditionKinds), is: z.string(), item: z.string().optional() }).optional(),
      id: z.string().optional(), offset: z.number().optional(),
    }),
    execute({ action, id, offset, ...input }, { threadId }) {
      if (!wakes) throw new Error("Tavern wakes unavailable.");
      if (action === "list" && id === undefined && Object.keys(input).length === 0) {
        if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) throw new Error("Use a nonnegative whole offset.");
        return JSON.stringify(wakes.list(threadId, offset));
      }
      if (offset === undefined) {
        if (action === "schedule" && id === undefined) return JSON.stringify(wakes.schedule(threadId, input));
        if (action === "cancel" && id && Object.keys(input).length === 0) {
          wakes.cancel(threadId, id);
          return "Wake cancelled.";
        }
      }
      throw new Error("Use timing and note fields for schedule, offset for list, or id for cancel.");
    },
  });
}
