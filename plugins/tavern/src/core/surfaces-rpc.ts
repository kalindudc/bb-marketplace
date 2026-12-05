import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { askId, askView } from "./ask.ts";
import type { QuestId } from "./ids.ts";
import { WORKER_JOBS } from "./jobs.ts";
import { journalStatuses, evidenceKinds } from "./journal.ts";
import { pendingSettingsCard, pendingSettingsTag, settingsTag } from "./settings-rpc.ts";
import { spendView } from "./spend.ts";
import { STANDINGS } from "./standing.ts";
import { workStates } from "./work.ts";

export const SURFACES_TAG = "surfaces";
export const ASKS_TAG = "asks";
export const ROW_BATCH_SIZE = 500;
export const surfaceQuestId = z.custom<QuestId>(value => typeof value === "string" && /^qst_.+$/.test(value));
const questId = surfaceQuestId;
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
  liveness: z.enum(["Failed", "Archived", "Closed", "Stopping", "Held", "Working", "Waiting", "Idle"]),
});
const rowIdentity = z.object({
  threadId, questId, job: z.enum(["keeper", "home-keeper", ...WORKER_JOBS]), kind: questKind,
  former: z.boolean(), formerName: z.string().optional(), descendant: z.boolean(), standing,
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
  standing, spend: spendView,
  plan: z.object({
    doneWhen: z.array(item), deliverables: z.array(item.extend({ state: z.enum(["seen", "claimed"]) })),
    notes: z.array(item), rules: z.array(item), changeCount: z.number(),
  }),
  steps: z.array(item.extend({
    parent: z.string().nullable(), status: z.enum(journalStatuses),
    evidence: z.array(z.object({ kind: z.enum(evidenceKinds), ref: z.string(), detail: z.string().optional(), exitCode: z.number().optional() })),
  })),
  asks: z.array(askView),
  ledgerCount: z.number().int().nonnegative(),
  workCount: z.number().int().nonnegative(),
  progress: z.object({
    doneWhen: z.array(item.extend({ backing: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("verdict"), id: z.string(), commit: z.string() }),
      z.object({ kind: z.literal("work"), id: z.string(), state: z.string(), url: z.string().nullable() }),
    ]).nullable() })),
    steps: z.array(z.object({ id: z.string(), work: z.array(z.object({ id: z.string(), state: z.string() })) })),
    workers: z.array(z.object({ threadId, name: z.string(), done: z.number(), total: z.number(), blocked: z.number(), doing: z.number(),
      current: item.extend({ state: z.enum(journalStatuses) }).nullable() })),
  }).optional(),
});
export type SurfaceStanding = z.output<typeof standing>;
export type RowIdentity = z.output<typeof rowIdentity>;
export type NeedsView = z.output<typeof needs>;
export type QuestView = z.output<typeof questView>;

export const LEDGER_FILTERS = ["all", "open", "answered", "alone", "withdrawn"] as const;
const ledgerFilter = z.enum(LEDGER_FILTERS);
export type LedgerFilter = z.output<typeof ledgerFilter>;
const ledgerRow = z.object({
  id: z.string(), askId: askId.nullable(), threadId: threadId.nullable(), question: z.string(),
  result: z.string().nullable(), at: z.number(), status: z.enum(["open", "answered", "alone", "withdrawn"]),
});
export type LedgerRow = z.output<typeof ledgerRow>;
const pageIndex = z.number().int().nonnegative().safe();
const scope = { questId: questId.optional() };
export const LOOKED_TAG = "looked";
const sinceRow = z.object({
  id: pageIndex, at: z.number(), questId, title: z.string(), label: z.string(), text: z.string(),
  threadId: threadId.nullable(), link: z.url().optional(), decision: z.boolean().optional(), askId: askId.optional(), intakeId: z.string().optional(),
});
export type SinceRow = z.output<typeof sinceRow>;
const steps = z.array(z.object({ id: z.string(), status: z.enum(journalStatuses) }));
const roomRows = z.array(z.object({ questId, steps, closedAt: z.number().nullable(), dropped: z.boolean() }));
export type RoomRow = z.output<typeof roomRows>[number];
const homeView = z.object({
  standing: standing.nullable(),
  asks: z.array(askView),
  intake: z.array(z.object({ id: z.string(), at: z.number(), text: z.string(), outcome: z.enum(["Started", "Waiting", "Routed", "Set aside"]),
    questId: questId.nullable(), reason: z.string().nullable(), link: z.string().nullable() })),
  next: pageIndex.nullable(),
});
const detailsView = z.object({
  workers: z.array(z.object({ threadId, job: z.enum(WORKER_JOBS), name: z.string(), liveness: z.string(), step: z.number().nullable() })),
  former: z.array(z.object({ threadId, name: z.string(), successorName: z.string().nullable(), endedAt: z.number(), reason: z.string().nullable() })),
  ledgerCount: pageIndex, dropped: z.boolean(),
});
export type HomeView = z.output<typeof homeView>;
export type QuestDetails = z.output<typeof detailsView>;

const tags = () => [ASKS_TAG, SURFACES_TAG, settingsTag];
export const surfacesRpc = defineRpcContract({
  "rows.identity": {
    input: z.strictObject({ threadIds: z.array(threadId).max(ROW_BATCH_SIZE) }),
    output: z.array(rowIdentity), tags,
  },
  "needs.list": {
    input: z.strictObject({}), output: needs, tags: () => [...tags(), pendingSettingsTag()],
  },
  "room.view": {
    input: z.strictObject({}), output: roomRows, tags,
  },
  "home.view": {
    input: z.strictObject({ offset: pageIndex.optional(), intakeId: z.string().optional() }), output: homeView, tags,
  },
  "quest.details": {
    input: z.strictObject({ questId }), output: detailsView, tags,
  },
  "since.list": {
    input: z.strictObject({ ...scope, through: pageIndex.optional(), offset: pageIndex.optional() }),
    output: z.object({ at: z.number().nullable(), through: pageIndex, count: pageIndex, next: pageIndex.nullable(), rows: z.array(sinceRow) }),
    tags: () => [...tags(), LOOKED_TAG],
  },
  "since.markRead": {
    input: z.strictObject({ ...scope, through: pageIndex }),
    output: z.object({}),
  },
  "ledger.search": {
    input: z.strictObject({ questId, filter: ledgerFilter.default("all"), query: z.string().trim().default(""), offset: pageIndex.default(0) }),
    output: z.object({ rows: z.array(ledgerRow), next: pageIndex.nullable(), counts: z.record(ledgerFilter, pageIndex) }), tags,
  },
  "quest.work": {
    input: z.strictObject({ questId, offset: pageIndex }),
    output: z.object({ items: z.array(z.object({ id: z.string(), title: z.string(), track: z.string(), state: z.enum(workStates) })), nextOffset: pageIndex.nullable() }), tags,
  },
  "quest.view": {
    input: z.strictObject({ questId }), output: questView, tags,
  },
});
