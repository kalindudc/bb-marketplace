import { z } from "zod";
import type { Workers } from "../workers.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerReleaseTool(registry: ReturnType<typeof createToolRegistry>, workers?: Workers) {
  registry.register("release", ["questKeeper"], {
    description: "Release a worker from your quest and stop its turn. Keep the thread and its work.",
    parameters: z.strictObject({ threadId: z.string().min(1) }),
    async execute({ threadId: worker }, { threadId }) {
      if (!workers) throw new Error("Tavern workers are not loaded.");
      return JSON.stringify(await workers.release(threadId, worker));
    },
  });
}
