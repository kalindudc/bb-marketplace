import { z } from "zod";
import { WORKER_JOBS } from "../../core/jobs.ts";
import type { Workers } from "../workers.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerHireTool(registry: ReturnType<typeof createToolRegistry>, workers?: Workers) {
  registry.register("hire", ["questKeeper"], {
    description: "Hire a worker for this quest. Give it a brief and scope (up to 8,000 UTF-8 bytes). A Smith or Warden defaults to a new worktree; a Ranger or Wanderer reuses yours.",
    parameters: z.strictObject({
      job: z.enum(WORKER_JOBS), brief: z.string(), name: z.string().optional(), model: z.string().optional(),
      environment: z.string().optional().describe("Existing local environment ID in this project."),
    }),
    async execute(input, { threadId }) {
      if (!workers) throw new Error("Tavern workers are not loaded.");
      return JSON.stringify(await workers.hire(threadId, input));
    },
  });
}
