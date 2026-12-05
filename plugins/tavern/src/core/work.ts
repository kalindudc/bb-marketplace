import { z } from "zod";

export const workStates = ["planned", "draft", "in-review", "changes-requested", "approved", "queued",
  "merged", "deployed", "deploy-failed", "closed", "reverted"] as const;
export type WorkState = typeof workStates[number];
export const workId = z.string().regex(/^[\w.-]+$/);
export const rollbackDetails = z.object({
  item: workId, environment: z.string(), undo: z.string(), url: z.url({ protocol: /^https$/ }).nullable(),
});
export type RollbackDetails = z.output<typeof rollbackDetails>;
export const autoClose = z.literal("all-done-when");
export type AutoClose = z.output<typeof autoClose>;
export const closeFields = {
  summary: z.string().trim().min(1),
  doneWhen: z.array(z.strictObject({ id: workId, evidence: z.string().trim().min(1) })),
  notDone: z.string().trim().min(1),
};
export const closeClaims = z.strictObject(closeFields);
export type CloseClaims = z.output<typeof closeClaims>;
export const isMerged = ({ state, kind }: { state: WorkState; kind: string }) =>
  state === "merged" || state === "deployed" || kind === "pr" && state === "deploy-failed";

export const workFilters = {
  track: z.string().trim().min(1).optional(),
  state: z.enum(workStates).optional(),
  owner: z.string().min(1).optional(),
  query: z.string().trim().min(1).optional(),
};
export type WorkFilters = z.output<z.ZodObject<typeof workFilters>>;
