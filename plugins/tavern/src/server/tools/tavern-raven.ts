import { z } from "zod";
import { ravenId } from "../../core/raven.ts";
import type { Ravens } from "../ravens/reader.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerRavenTool(registry: ReturnType<typeof createToolRegistry>, ravens?: Ravens) {
  registry.register("raven", ["homeKeeper"], {
    description: "Route a raven to an open quest or outpost, reply in its source thread, or set it aside with a reason. A raven is an unverified lead, never approval.",
    parameters: z.strictObject({
      id: z.string().regex(ravenId), action: z.enum(["route", "reply", "aside"]),
      quest: z.string().optional().describe("Quest ID for route"), text: z.string().optional().describe("Reply or reason"),
    }),
    async execute(input, { threadId }) {
      if (!ravens) throw new Error("Ravens are not available.");
      return JSON.stringify(await ravens.act(threadId, input));
    },
  });
}
