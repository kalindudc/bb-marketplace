import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

export const guardHost = defineRpcContract({
  checkCheckout: {
    input: z.object({ path: z.string(), commit }),
    output: z.enum(["clean", "dirty", "moved"]),
  },
  makerHistory: {
    input: z.object({ path: z.string(), commit, checkerPath: z.string().optional() }),
    output: z.enum(["ancestor", "not-ancestor", "same-checkout", "unreadable"]),
  },
  installGuard: { input: z.enum(["tavern", "tavern-lab"]), output: z.null() },
});
