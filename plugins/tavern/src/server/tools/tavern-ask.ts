import { z } from "zod";
import { ASK_DIRECTIVE, askId, askQuestions, askVersion, draftFields } from "../../core/ask.ts";
import type { Asks } from "../asks.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerAskTool(registry: ReturnType<typeof createToolRegistry>, asks?: Asks) {
  const workers = ["smith", "warden", "ranger", "wanderer"] as const;
  registry.register("ask", ["questKeeper", "homeKeeper", ...workers], {
    description: "Ask a plain question.",
    parameters: z.strictObject({
      action: z.enum(["ask", "revise", "withdraw"]), id: askId.optional(), version: askVersion.optional(),
      reason: z.string().trim().min(1).optional(), draft: z.strictObject(draftFields).optional(), questions: askQuestions.optional(),
    }),
    execute({ action, id, version, reason, draft, questions }, { threadId }) {
      if (!asks) throw new Error("Tavern asks are not loaded.");
      if (draft && questions) throw new Error("Give a single draft or a list of questions, not both.");
      if (action === "ask" && !id && !version && !reason) {
        if (questions) return directive(asks.createBatch(threadId, questions));
        if (draft) return directive(asks.create(threadId, draft));
      }
      if (action === "revise" && id && version && reason && (draft || questions)) {
        return directive(asks.revise(threadId, id, version, reason, draft ?? { questions: questions! }));
      }
      if (action === "withdraw" && id && version && reason && !draft && !questions) {
        asks.withdraw(threadId, id, version, reason);
        return `Ask ${id} v${version} withdrawn.`;
      }
      throw new Error("Give draft or questions to ask; add id, version and reason to revise; give only id, version and reason to withdraw.");
    },
  }, { roles: workers, parameters: z.strictObject({ action: z.literal("ask"), questions: z.array(z.object({
    header: z.string(), question: z.string(), options: z.array(z.object({ label: z.string(), detail: z.string() })),
    recommendation: z.int(), why: z.string().optional(),
  })) }) });
}

export const directive = ({ id }: { id: string }) => `::${ASK_DIRECTIVE}{id="${id}"}`;
