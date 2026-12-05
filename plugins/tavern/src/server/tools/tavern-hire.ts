import { z } from "zod";
import { WORKER_JOBS } from "../../core/jobs.ts";
import type { Workers } from "../workers.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerHireTool(registry: ReturnType<typeof createToolRegistry>, workers?: Workers) {
  registry.register("hire", ["questKeeper"], {
    description: "Hire a worker with a brief and scope. Placement rules apply unless you choose an environment. By default Smiths and Wardens start in new worktrees; Rangers and Wanderers reuse yours.",
    parameters: z.strictObject({
      job: z.enum(WORKER_JOBS), brief: z.string(), name: z.string().optional(), model: z.string().optional(),
      environment: z.string().trim().min(1).optional().describe("Existing local environment ID, or local to skip placement."),
      maker: z.string().trim().min(1).optional().describe("For a placed Warden, the maker thread whose branch to start from."),
      roundMinutes: z.int().positive().optional().describe("Outpost only. Repeat at or above Shortest tick."),
    }),
    async execute(input, { threadId }) {
      if (!workers) throw new Error("Tavern workers are not loaded.");
      return JSON.stringify(await workers.hire(threadId, input));
    },
  });
}
