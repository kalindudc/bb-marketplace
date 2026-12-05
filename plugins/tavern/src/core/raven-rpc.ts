import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ravenId, ravenSendInput } from "./raven.ts";

export const ravenRpc = defineRpcContract({
  "raven.send": { input: ravenSendInput, output: z.object({ id: z.string().regex(ravenId) }) },
  "ravens.status": { input: z.null(), output: z.object({
    enabled: z.boolean(), paused: z.boolean(), lastGoodRead: z.number().nullable(), lastError: z.string().nullable(), itemsToday: z.number(),
  }) },
});
