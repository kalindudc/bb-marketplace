import { defineRpcContract, experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { HELD_KINDS } from "../core/held-acts.ts";
import { RUN_ONCE } from "./guard/card-reply.ts";
import type { Authority } from "./guard/route.ts";

export const cardTag = (threadId: string) => `held-card:${threadId}`;
const threadId = z.string().min(1);

export const authorityRpc = defineRpcContract({
  heldCard: {
    input: z.strictObject({ threadId }),
    output: z.strictObject({
      id: z.uuid(), actor: threadId, kind: z.enum(HELD_KINDS), target: z.string(),
      command: z.string(), cwd: z.string(), runLabel: z.literal(RUN_ONCE), canReply: z.boolean(), check: z.string().nullable(),
    }).nullable(),
    tags: ({ threadId }) => [cardTag(threadId)],
  },
  answerHeldCard: {
    input: z.strictObject({ threadId, id: z.uuid(), decision: z.enum(["approve", "decline"]) }),
    output: z.literal(true),
  },
});

export function authorityHandlers(authority: Authority) {
  return {
    heldCard: ({ threadId }: { threadId: string }) => authority.card(threadId),
    answerHeldCard: ({ threadId, id, decision }: { threadId: string; id: string; decision: "approve" | "decline" },
      { experimental_caller }: { experimental_caller: { kind: "client" | "plugin" } }) => {
      if (experimental_caller.kind !== "client") throw new experimental_PluginRpcRefusal({
        code: "forbidden", message: "A plugin cannot answer a Tavern card.",
      });
      if (!authority.answerCard(threadId, id, decision)) throw new experimental_PluginRpcRefusal({
        code: "conflict", message: "This exact-act card is no longer open in this thread.",
      });
      return true as const;
    },
  };
}
