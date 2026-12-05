import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { HELD_KINDS } from "./held-acts.ts";

export const SETUP_TAG = "setup";
export const setupHoldTag = (threadId: string) => `setup-hold:${threadId}`;
export const setupHint = "Tavern is using its defaults. Set up with an agent, about five minutes.";
export const setupStatusSchema = z.strictObject({
  state: z.enum(["not-started", "in-progress", "done", "not-now"]),
  threadId: z.string().nullable(),
  at: z.number().nullable(),
  method: z.enum(["settings", "confirmation", "import"]).nullable(),
});

export type SetupStatus = z.output<typeof setupStatusSchema>;
export const setupOffered = (state: SetupStatus["state"]) => state === "not-started" || state === "in-progress";
const threadId = z.string().min(1);

export const setupRpc = defineRpcContract({
  "setup.start": { input: z.strictObject({}), output: z.strictObject({ threadId }) },
  "setup.status": { input: z.strictObject({}), output: setupStatusSchema, tags: () => [SETUP_TAG] },
  "setup.notNow": { input: z.strictObject({}), output: setupStatusSchema },
  "setup.hold": {
    input: z.strictObject({ threadId }),
    output: z.strictObject({ id: z.uuid(), kind: z.enum(HELD_KINDS), target: z.string(), command: z.string(), cwd: z.string() }).nullable(),
    tags: input => [setupHoldTag(input.threadId)],
  },
  "setup.answerHold": {
    input: z.strictObject({ threadId, id: z.uuid(), approve: z.boolean() }),
    output: z.strictObject({ approved: z.boolean() }),
  },
});
