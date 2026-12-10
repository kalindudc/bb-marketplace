import { z } from "zod";
import type { Workers } from "../workers.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerReleaseTool(registry: ReturnType<typeof createToolRegistry>, workers?: Workers) {
  registry.register("release", ["questKeeper"], {
    description: "Release and archive a worker when idle, or pass keep with a reason to reuse it.",
    parameters: z.strictObject({ threadId: z.string().min(1), keep: z.string().trim().min(1).optional(), reason: z.string().optional() }),
    async execute({ threadId: worker, keep, reason }, { threadId }) {
      if (!workers) throw new Error("Tavern workers are not loaded.");
      if (keep !== undefined && reason !== undefined) throw new Error("Use keep or give a release reason, not both.");
      return JSON.stringify(keep === undefined ? await workers.release(threadId, worker, reason) : workers.keep(threadId, worker, keep));
    },
  });
}
