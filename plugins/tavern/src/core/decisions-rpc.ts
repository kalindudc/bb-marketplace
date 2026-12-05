import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { askId } from "./ask.ts";

const actions = ["apply", "approve", "decline", "option-1", "option-2", "option-3", "words", "batch"] as const;
export type DecisionAction = typeof actions[number];
export const decisionActionLabel = {
  apply: "Apply changes", approve: "Run it once", decline: "Decline", "option-1": "Answer with option 1",
  "option-2": "Answer with option 2", "option-3": "Answer with option 3", words: "Send an answer in their own words", batch: "Submit all answers",
} satisfies Record<DecisionAction, string>;

const decisionFailure = z.strictObject({
  kind: z.enum(["ask", "settings", "setup"]), id: askId, action: z.enum(actions), message: z.string().trim().min(1),
});
export type DecisionFailure = z.input<typeof decisionFailure>;

export const decisionsRpc = defineRpcContract({
  "decisions.reportFailure": { input: decisionFailure, output: z.null() },
});
