import { z } from "zod";
import { WORKER_JOBS } from "../../core/jobs.ts";
import type { Workers } from "../workers.ts";
import type { createToolRegistry } from "./registry.ts";

const report = z.strictObject({
  status: z.enum(["done", "blocked", "question"]), summary: z.string().trim().min(1), evidence: z.string().optional(),
});
const wardenReport = report.extend({
  verdict: z.strictObject({
    result: z.enum(["verified", "rejected"]), commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
    maker: z.string().min(1), entry: z.string().optional(), deliverable: z.string().optional(),
  }).optional(),
});

export function registerReportTool(registry: ReturnType<typeof createToolRegistry>, workers?: Workers) {
  registry.register("report", ["questKeeper", ...WORKER_JOBS], {
    description: "Report results and blockers, or ask your Keeper a question. A Keeper's own check is author evidence.",
    parameters: wardenReport,
    async execute(input, { threadId, signal }) {
      if (!workers) throw new Error("Tavern workers are not loaded.");
      return JSON.stringify(await workers.report(threadId, input, signal));
    },
  }, { roles: ["questKeeper", "ranger", "smith", "wanderer"], parameters: report });
}
