import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

export const guardHost = defineRpcContract({
  checkoutInfo: {
    input: z.object({ path: z.string(), checkedCommit: commit.optional() }),
    output: z.object({ head: commit.nullable(), origin: z.string().nullable() }),
  },
  checkCheckout: {
    input: z.object({ path: z.string(), commit: commit.optional() }),
    output: z.discriminatedUnion("status", [
      z.object({ status: z.literal("clean"), tree: commit }),
      z.object({ status: z.literal("dirty") }), z.object({ status: z.literal("moved") }),
    ]),
  },
  makerHistory: {
    input: z.object({ path: z.string(), commit, tree: commit, checkerPath: z.string().optional() }),
    output: z.enum(["ancestor", "not-ancestor", "same-checkout", "unreadable"]),
  },
  installGuard: { input: z.enum(["tavern", "tavern-lab"]), output: z.null() },
});
