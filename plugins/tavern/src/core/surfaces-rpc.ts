import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { workerChainView, workerReportView } from "./worker-record.ts";
import { askId, askView } from "./ask.ts";
import type { QuestId } from "./ids.ts";
import { WORKER_JOBS } from "./jobs.ts";
import { notesTag } from "./notes.ts";
import { journalStatuses, evidenceKinds } from "./journal.ts";
import { pendingSettingsCard, pendingSettingsTag, settingsTag } from "./settings-rpc.ts";
import { spendView } from "./spend.ts";
import { QUEST_KINDS } from "./quest.ts";
import { STANDINGS } from "./standing.ts";
import { insightInput, insightView } from "./insights.ts";
import { workStates } from "./work.ts";
import { HOMEPAGE_QUESTS } from "./homepage-quests.ts";
import { statusView } from "./status.ts";

export const SURFACES_TAG = "surfaces";
export const ASKS_TAG = "asks";
export const ROW_BATCH_SIZE = 500;
export const surfaceQuestId = z.custom<QuestId>(value => typeof value === "string" && /^qst_.+$/.test(value));
const questId = surfaceQuestId;
const threadId = z.string().min(1);
export const questKind = z.enum(QUEST_KINDS);
const item = z.object({ id: z.string(), text: z.string() });
const planNote = item.extend({ title: z.string().optional(), source: z.string().optional() });
const standing = z.object({
  quest: z.object({
    questId, kind: questKind, name: z.string(), shortName: z.string(), title: z.string(), mandate: z.string(),
    outpostId: questId.nullable(), state: z.enum(["open", "closed"]),
  }),
  keeper: z.object({ questId, threadId, name: z.string(), revision: z.number() }),
  label: z.string().optional(), twin: z.number().int().optional(), state: z.enum(STANDINGS), closed: z.boolean(), paused: z.boolean(), openAsks: z.number(), oldestAt: z.number().nullable(),
  keeperFailed: z.boolean(), keeperActive: z.boolean(), openSteps: z.boolean(), blockedSteps: z.number(),
  lastActivityAt: z.number(), blockedMinutes: z.number(), quiet: z.boolean(), reason: z.string(), changedAt: z.number().nullable(),
  keeperUpdatedAt: z.number().nullable(), update: statusView.optional(),
  liveness: z.enum(["Failed", "Archived", "Closed", "Stopping", "Held", "Working", "Waiting", "Idle"]),
});
const rowIdentity = z.object({
  threadId, questId, job: z.enum(["keeper", "home-keeper", ...WORKER_JOBS]), kind: questKind,
  former: z.boolean(), formerName: z.string().optional(), descendant: z.boolean(), standing,
});
const needs = z.object({
  count: z.number(), paused: z.boolean(), working: z.number().int().nonnegative().optional(), standings: z.array(standing), blocked: z.array(standing),
  queue: z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("ask"), item: askView }),
    z.object({ kind: z.literal("settings"), item: pendingSettingsCard }),
  ])),
  more: z.array(z.object({ questId: z.string(), name: z.string(), first: askId, count: z.number() })),
});
const counts = z.array(z.object({ state: z.enum(workStates), count: z.number().int().nonnegative() }));
const webUrl = z.url({ protocol: /^https?$/ });
const outpostView = z.object({
  instructions: z.string(), paths: z.array(z.string()), projects: z.array(z.string()), links: z.array(webUrl),
  probes: z.array(z.object({ path: z.string(), approved: z.boolean().optional(), status: z.enum(["ok", "warn", "fail"]).nullable(),
    changedAt: z.number().nullable(), summary: z.string().nullable() })),
  rounds: z.array(z.object({ threadId, name: z.string(), at: z.number().nullable() })),
});
export type OutpostView = z.output<typeof outpostView>;
const ending = z.object({
  kind: z.enum(["closed", "dropped"]), summary: z.string().nullable(), at: z.number().nullable(),
  decidedBy: z.string().nullable(), notDone: z.string().nullable(), note: z.boolean(),
  criteria: z.array(item.extend({ met: z.boolean() })),
});
const outcome = z.union([ending, z.object({
  kind: z.literal("latest"), summary: z.string(), keeper: z.string(), at: z.number(),
})]);
export type QuestOutcomeView = z.output<typeof outcome>;
const questView = z.object({
  standing, spend: spendView, outcome: outcome.optional(), takeover: z.object({ line: z.string(), at: z.number() }).optional(),
  plan: z.object({
    doneWhen: z.array(item), deliverables: z.array(item.extend({ state: z.enum(["seen", "claimed"]) })),
    notes: z.array(planNote), rules: z.array(item), changeCount: z.number(),
  }),
  steps: z.array(item.extend({
    parent: z.string().nullable(), status: z.enum(journalStatuses), owner: threadId.nullable().optional(),
    evidence: z.array(z.object({ kind: z.enum(evidenceKinds), ref: z.string(), detail: z.string().optional(), exitCode: z.number().optional() })),
  })),
  asks: z.array(askView),
  ledgerCount: z.number().int().nonnegative(),
  workCounts: counts,
  workSummary: z.object({ openPrs: z.number().int().nonnegative(), mergedPrs: z.number().int().nonnegative(), deploys: z.number().int().nonnegative() }),
  prsNeedKeeper: z.number().int().nonnegative(),
  outpost: outpostView.optional(),
  progress: z.object({
    doneWhen: z.array(item.extend({ evidenceText: z.string().optional(), backing: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("verdict"), id: z.string(), commit: z.string(), checker: z.string().nullable(),
        family: z.string(), sameFamily: z.boolean(), currentHead: z.string().optional() }),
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
const decisionRow = ledgerRow.omit({ askId: true }).extend({
  status: z.enum(["answered", "withdrawn", "alone"]),
  by: z.string().nullable(), surface: z.string().nullable(), note: z.string().nullable(),
});
export type DecisionRow = z.output<typeof decisionRow>;
const pageIndex = z.number().int().nonnegative().safe();
const scope = { questId: questId.optional() };
export const LOOKED_TAG = "looked";
const statusNote = statusView.extend({ caption: z.string().optional() });
const sinceRow = z.object({
  status: statusNote.optional(), earlier: z.array(statusNote).optional(), count: z.int().min(2).optional(),
  id: pageIndex, at: z.number(), questId, title: z.string(), label: z.string(), text: z.string(),
  threadId: threadId.nullable(), source: z.string().optional(), caption: z.string().optional(), link: z.url().optional(), decision: z.boolean().optional(), askId: askId.optional(), intakeId: z.string().optional(),
});
export type SinceRow = z.output<typeof sinceRow>;
const sinceEntry = sinceRow.extend({ unread: z.boolean() });
const sinceGroup = z.object({ questId, title: z.string(), questKind, count: pageIndex,
  kinds: z.array(z.object({ kind: z.string(), count: pageIndex, unread: pageIndex, latest: sinceEntry })),
});
export type SinceGroup = z.output<typeof sinceGroup>;
const steps = z.array(z.object({ id: z.string(), status: z.enum(journalStatuses), owner: threadId.nullable().optional() }));
const roomRows = z.array(z.object({ questId, steps, closedAt: z.number().nullable(), dropped: z.boolean(), startedBy: z.string().optional() }));
export type RoomRow = z.output<typeof roomRows>[number];
const intakeRow = z.object({
  id: z.string(), at: z.number(), text: z.string(), outcome: z.enum(["Started", "Waiting", "Routed", "Set aside"]),
  questId: questId.nullable(), reason: z.string().nullable(), link: z.string().nullable(),
  replyState: z.enum(["owed", "failed"]).nullish(),
});
const homeView = z.object({
  standing: standing.nullable(), asks: z.array(askView), intake: z.array(intakeRow), intakeCount: pageIndex,
  ravensEnabled: z.boolean().optional(),
});
const detailsView = z.object({
  workers: z.array(z.object({ threadId, job: z.enum(WORKER_JOBS), name: z.string(), liveness: z.string(), step: z.number().nullable(),
    retention: z.string().optional(), update: statusView.optional(), latestReport: workerReportView.optional(),
    handoffs: z.array(workerReportView).optional(), chains: z.array(workerChainView).optional(),
    placement: z.object({ label: z.string(), remote: z.boolean(), forge: z.string().nullable() }).optional(),
    verdict: z.object({ result: z.enum(["verified", "rejected"]), commit: z.string(), tree: z.string() }).optional(),
  })),
  former: z.array(z.object({ threadId, name: z.string(), successorName: z.string().nullable(), endedAt: z.number(), reason: z.string().nullable() })),
  ledgerCount: pageIndex, dropped: z.boolean(),
});
export type HomeView = z.output<typeof homeView>;
export type QuestDetails = z.output<typeof detailsView>;
export type WorkerDetails = QuestDetails["workers"][number];

const tags = () => [ASKS_TAG, SURFACES_TAG, settingsTag];
export const surfacesRpc = defineRpcContract({
  insights: { input: insightInput, output: insightView, tags },
  "rows.identity": {
    input: z.strictObject({ threadIds: z.array(threadId).max(ROW_BATCH_SIZE) }),
    output: z.array(rowIdentity), tags,
  },
  "draft.preview": {
    input: z.strictObject({ seed: z.int().min(0).max(2 ** 32 - 1), projectId: z.string().min(1).optional(),
      hostId: z.string().min(1).optional(), environmentId: z.string().min(1).optional() }),
    output: z.object({ keeper: z.string(), project: z.string().nullable(), machine: z.string().nullable() }), tags,
  },
  "needs.list": {
    input: z.strictObject({}), output: needs, tags: () => [...tags(), pendingSettingsTag()],
  },
  "room.view": {
    input: z.strictObject({ questIds: z.array(questId).max(HOMEPAGE_QUESTS).optional() }), output: roomRows, tags,
  },
  "room.tally": {
    input: z.strictObject({ start: pageIndex, end: pageIndex }).refine(({ start, end }) => start < end),
    output: z.object({ closed: pageIndex, answered: pageIndex }), tags,
  },
  "home.view": {
    input: z.strictObject({ intakeId: z.string().optional() }), output: homeView, tags,
  },
  "home.intake": {
    input: z.strictObject({ offset: pageIndex.default(0) }), output: z.object({ rows: z.array(intakeRow), next: pageIndex.nullable() }), tags,
  },
  "quest.details": {
    input: z.strictObject({ questId }), output: detailsView, tags,
  },
  "since.groups": {
    input: z.strictObject({ ...scope, through: pageIndex.optional(), offset: pageIndex.optional() }),
    output: z.object({ at: z.number().nullable(), through: pageIndex, count: pageIndex, next: pageIndex.nullable(), groups: z.array(sinceGroup) }),
    tags: () => [...tags(), LOOKED_TAG],
  },
  "since.list": {
    input: z.strictObject({ ...scope, through: pageIndex.optional(), offset: pageIndex.optional(), kind: z.string().min(1).optional(), room: z.boolean().optional() })
      .refine(({ kind, questId, room }) => kind ? !!questId : room === undefined),
    output: z.object({ at: z.number().nullable(), through: pageIndex, count: pageIndex, next: pageIndex.nullable(), rows: z.array(sinceEntry) }),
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
  "ledger.record": {
    input: z.strictObject({ questId, anchor: askId }), output: ledgerRow.nullable(), tags,
  },
  "work.list": {
    input: z.strictObject({ questId, offset: pageIndex.default(0), query: z.string().trim().default(""), state: z.enum(workStates).optional() }),
    output: z.object({ items: z.array(z.object({ id: z.string(), title: z.string(), track: z.string(), state: z.enum(workStates),
      needsKeeper: z.boolean(), kind: z.enum(["pr", "deploy", "rollback"]), owner: threadId.nullable(), url: webUrl.nullable(),
      deploys: z.array(z.object({ id: pageIndex, environment: z.string(), state: z.string(), url: webUrl.nullable() })),
    })), nextOffset: pageIndex.nullable() }), tags,
  },
  "wakes.list": {
    input: z.strictObject({ ...scope, threadId: threadId.optional(), offset: pageIndex.default(0) }),
    output: z.object({ items: z.array(z.object({ id: z.string(), kind: z.enum(["once", "tick", "condition"]),
      nextAt: z.number(), intervalMs: z.number().nullable(), deadline: z.number().nullable(), note: z.string(),
      condition: z.object({ is: z.string(), item: z.string().optional() }).nullable(),
    })), nextOffset: pageIndex.nullable() }), tags,
  },
  "quest.peek": {
    input: z.strictObject({ questId }),
    output: z.object({ standing, verified: pageIndex, total: pageIndex, ask: askView.pick({ id: true, question: true }).nullable() }), tags,
  },
  "quest.view": {
    input: z.strictObject({ questId }), output: questView, tags: ({ questId }) => [...tags(), notesTag(questId)],
  },
  "quest.decisions": {
    input: z.strictObject({ questId, offset: pageIndex.default(0) }),
    output: z.object({ rows: z.array(decisionRow), next: pageIndex.nullable(), count: pageIndex }), tags,
  },
  "quest.history": {
    input: z.strictObject({ questId, through: pageIndex.optional(), offset: pageIndex.default(0), kind: z.string().min(1).optional() }),
    output: z.object({ through: pageIndex, count: pageIndex, next: pageIndex.nullable(), kinds: z.array(z.string()),
      rows: z.array(sinceRow.extend({ unread: z.boolean() })) }),
    tags: () => [...tags(), LOOKED_TAG],
  },
});
