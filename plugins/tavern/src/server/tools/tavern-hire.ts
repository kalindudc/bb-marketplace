import { z } from "zod";
import { WORKER_JOBS } from "../../core/jobs.ts";
import type { Workers } from "../workers.ts";
import type { createToolRegistry } from "./registry.ts";

const hireInput = z.strictObject({
  job: z.enum(WORKER_JOBS), brief: z.string(), model: z.string().optional(),
  environment: z.string().trim().min(1).optional().describe("Existing local environment ID, or local to skip placement."),
  maker: z.string().trim().min(1).optional().describe("For a placed Warden, the maker thread whose branch to start from."),
  from: z.array(z.uuid()).optional().describe("Attach reports from this quest by ID."),
  roundMinutes: z.int().positive().optional().describe("Outpost only. Repeat at or above Shortest tick."),
});

// Accept the old field at runtime without advertising it in the tool schema.
const hireParameters = hireInput.extend({ name: z.unknown().optional() })
  .meta({ properties: hireInput.toJSONSchema({ io: "input" }).properties });

export function registerHireTool(registry: ReturnType<typeof createToolRegistry>, workers?: Workers) {
  registry.register("hire", ["questKeeper"], {
    description: "Hire a worker with a brief and scope. Placement rules apply unless you choose an environment. By default Smiths and Wardens start in new worktrees; Rangers and Wanderers reuse yours.",
    parameters: hireParameters,
    async execute(input, { threadId }) {
      if (!workers) throw new Error("Tavern workers are not loaded.");
      const { name, ...request } = input;
      const hired = await workers.hire(threadId, request);
      return JSON.stringify(name !== undefined ? {
        ...hired, note: "The supplied name was ignored. Tavern picks names from Settings.",
      } : hired);
    },
  });
}
