import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { askView } from "./ask.ts";
import { WORKER_JOBS } from "./jobs.ts";
import { journalStatuses } from "./journal.ts";
import { pendingSettingsCard, pendingSettingsTag, settingsTag } from "./settings-rpc.ts";
import { ASKS_TAG, SURFACES_TAG, questKind, surfaceQuestId } from "./surfaces-rpc.ts";
import { STANDINGS } from "./standing.ts";
import { statusView } from "./status.ts";
import { workerRecordView } from "./worker-record.ts";

const threadId = z.string().min(1);
const input = z.strictObject({ threadId });
const keeper = z.object({ threadId, name: z.string() });
const context = z.object({
  questId: surfaceQuestId, kind: questKind, name: z.string(), title: z.string(), shortName: z.string(), keeper,
  job: z.enum(["keeper", "home-keeper", ...WORKER_JOBS]),
  holderName: z.string().nullable(), takeover: z.object({ line: z.string(), reason: z.string(), at: z.number().optional() }).nullable(),
  former: z.boolean(), failure: z.object({ replacing: z.boolean(), home: keeper.nullable() }).nullable(),
  state: z.enum(STANDINGS), reason: z.string(), paused: z.boolean(), openAsks: z.number().int().nonnegative(), keeperActive: z.boolean(),
  questWidget: z.enum(["row", "context"]), rowHidden: z.boolean(), update: statusView.optional(),
  steps: z.array(z.object({ id: z.string(), status: z.enum(journalStatuses) })),
  homeCount: z.number().int().nonnegative(), workerStep: z.number().int().positive().nullable(),
});
const decision = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ask"), item: askView, messageId: z.string().nullable(), via: z.string().optional() }),
  z.object({ kind: z.literal("settings"), item: pendingSettingsCard, messageId: z.string().nullable() }),
]);
const receipt = z.object({ key: z.string().optional(), messageId: z.string(), label: z.string(), at: z.number() });
export type ThreadContext = z.output<typeof context>;
export type ThreadDecision = z.output<typeof decision>;
export type TranscriptReceipt = z.output<typeof receipt>;
export const transcriptTag = (threadId: string) => `transcript:${threadId}`;
export const questRowTag = (threadId: string) => `quest-row:${threadId}`;
export const threadRpc = defineRpcContract({
  "thread.quest": { input, output: context.nullable(), tags: ({ threadId }) => [SURFACES_TAG, ASKS_TAG, settingsTag, questRowTag(threadId)] },
  "thread.setQuestRow": { input: input.extend({ hidden: z.boolean().optional() }), output: z.object({ hidden: z.boolean() }) },
  "thread.workerRecord": { input, output: workerRecordView.nullable(), tags: () => [SURFACES_TAG] },
  "thread.workerBrief": { input, output: z.string().nullable(), tags: () => [SURFACES_TAG] },
  "thread.decisions": { input, output: z.array(decision), tags: ({ threadId }) => [SURFACES_TAG, ASKS_TAG, pendingSettingsTag(), transcriptTag(threadId)] },
  "thread.receipts": { input, output: z.array(receipt), tags: ({ threadId }) => [transcriptTag(threadId)] },
});
