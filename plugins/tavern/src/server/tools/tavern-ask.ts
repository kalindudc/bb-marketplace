import { z } from "zod";
import { ASK_DIRECTIVE, askId, askVersion, draftFields } from "../../core/ask.ts";
import type { Asks } from "../asks.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerAskTool(registry: ReturnType<typeof createToolRegistry>, asks?: Asks) {
  registry.register("ask", ["questKeeper", "homeKeeper"], {
    description: "Ask, revise or withdraw a plain decision. Put the returned directive on its own line. See the Keeper skill.",
    parameters: z.strictObject({
      action: z.enum(["ask", "revise", "withdraw"]), id: askId.optional(), version: askVersion.optional(),
      reason: z.string().trim().min(1).optional(), draft: z.strictObject(draftFields).optional(),
    }),
    execute({ action, id, version, reason, draft }, { threadId }) {
      if (!asks) throw new Error("Tavern asks are not loaded.");
      if (action === "ask" && draft && !id && !version && !reason) {
        return directive(asks.create(threadId, draft));
      }
      if (action === "revise" && id && version && reason && draft) {
        return directive(asks.revise(threadId, id, version, reason, draft));
      }
      if (action === "withdraw" && id && version && reason && !draft) {
        asks.withdraw(threadId, id, version, reason);
        return `Ask ${id} v${version} withdrawn.`;
      }
      throw new Error("Give draft to ask; add id, version and reason to revise; give only id, version and reason to withdraw.");
    },
  });
}

export const directive = ({ id, version }: { id: string; version: number }) =>
  `::${ASK_DIRECTIVE}{id="${id}"}\nAsk ${id} v${version}. To answer in chat: answer ${id} v${version}: <your words>`;
