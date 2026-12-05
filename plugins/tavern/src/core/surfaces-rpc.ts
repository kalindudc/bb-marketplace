import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { askId, askView } from "./ask.ts";
import type { QuestId } from "./ids.ts";
import { WORKER_JOBS } from "./jobs.ts";
import { journalStatuses, evidenceKinds } from "./journal.ts";
import { pendingSettingsCard, pendingSettingsTag, settingsTag } from "./settings-rpc.ts";
import { STANDINGS } from "./standing.ts";

export const SURFACES_TAG = "surfaces";
export const ASKS_TAG = "asks";
export const ROW_BATCH_SIZE = 500;
const questId = z.custom<QuestId>(value => typeof value === "string" && /^qst_.+$/.test(value));
const threadId = z.string().min(1);
const questKind = z.enum(["home", "quest", "outpost"]);
const item = z.object({ id: z.string(), text: z.string() });
const standing = z.object({
  quest: z.object({
    questId, kind: questKind, name: z.string(), shortName: z.string(), title: z.string(), mandate: z.string(),
    outpostId: questId.nullable(), state: z.enum(["open", "closed"]),
  }),
  keeper: z.object({ questId, threadId, name: z.string(), revision: z.number() }),
  state: z.enum(STANDINGS), closed: z.boolean(), paused: z.boolean(), openAsks: z.number(), oldestAt: z.number().nullable(),
  keeperFailed: z.boolean(), keeperActive: z.boolean(), openSteps: z.boolean(), blockedSteps: z.number(),
  lastActivityAt: z.number(), blockedMinutes: z.number(), quiet: z.boolean(),
  keeperUpdatedAt: z.number().nullable(),
  liveness: z.enum(["Failed", "Closed", "Stopping", "Held", "Working", "Waiting", "Idle"]),
});
const rowIdentity = z.object({
  threadId, questId, job: z.enum(["keeper", "home-keeper", ...WORKER_JOBS]), kind: questKind,
  former: z.boolean(), descendant: z.boolean(), standing,
});
const needs = z.object({
  count: z.number(), paused: z.boolean(), standings: z.array(standing), blocked: z.array(standing),
  queue: z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("ask"), item: askView }),
    z.object({ kind: z.literal("settings"), item: pendingSettingsCard }),
  ])),
  more: z.array(z.object({ questId: z.string(), name: z.string(), first: askId, count: z.number() })),
});
const questView = z.object({
  standing,
  plan: z.object({
    doneWhen: z.array(item), deliverables: z.array(item.extend({ state: z.enum(["seen", "claimed"]) })),
    notes: z.array(item), rules: z.array(item), changeCount: z.number(),
  }),
  steps: z.array(item.extend({
    parent: z.string().nullable(), status: z.enum(journalStatuses),
    evidence: z.array(z.object({ kind: z.enum(evidenceKinds), ref: z.string(), detail: z.string().optional(), exitCode: z.number().optional() })),
  })),
  asks: z.array(askView),
});
export type SurfaceStanding = z.output<typeof standing>;
export type RowIdentity = z.output<typeof rowIdentity>;
export type NeedsView = z.output<typeof needs>;
export type QuestView = z.output<typeof questView>;

const tags = () => [ASKS_TAG, SURFACES_TAG, settingsTag];
export const surfacesRpc = defineRpcContract({
  "rows.identity": {
    input: z.strictObject({ threadIds: z.array(threadId).max(ROW_BATCH_SIZE) }),
    output: z.array(rowIdentity), tags,
  },
  "needs.list": {
    input: z.strictObject({}), output: needs, tags: () => [...tags(), pendingSettingsTag()],
  },
  "quest.view": {
    input: z.strictObject({ questId }), output: questView, tags,
  },
});
