import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const guardHost = defineRpcContract({
  installGuard: { input: z.enum(["tavern", "tavern-lab"]), output: z.null() },
});
