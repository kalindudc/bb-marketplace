import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { rollbackDetails } from "../core/work.ts";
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
      command: z.string(), cwd: z.string(), runLabel: z.literal(RUN_ONCE), canReply: z.boolean(), check: z.string().nullable(), rollback: rollbackDetails.optional(),
    }).nullable(),
    tags: ({ threadId }) => [cardTag(threadId)],
  },
});

export function authorityHandlers(authority: Authority) {
  return {
    heldCard: ({ threadId }: { threadId: string }) => authority.card(threadId),
  };
}
