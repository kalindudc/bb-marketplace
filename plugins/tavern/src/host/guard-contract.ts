import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const guardHost = defineRpcContract({
  checkCheckout: {
    input: z.object({ path: z.string(), commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/) }),
    output: z.enum(["clean", "dirty", "moved"]),
  },
  installGuard: { input: z.enum(["tavern", "tavern-lab"]), output: z.null() },
});
