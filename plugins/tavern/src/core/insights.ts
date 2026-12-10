import { z } from "zod";

export const DAY_MS = 86_400_000;
export const INSIGHT_RANGES = { "7d": 7, "30d": 30, "90d": 90 } as const;
export const INSIGHT_TABS = { overview: "Overview", spend: "Spend", activity: "Activity" } as const;
export const insightRange = z.enum(Object.keys(INSIGHT_RANGES) as (keyof typeof INSIGHT_RANGES)[]);
export const insightTab = z.enum(Object.keys(INSIGHT_TABS) as (keyof typeof INSIGHT_TABS)[]);
export const insightInput = z.object({ range: insightRange, tab: insightTab, offset: z.number().int().nonnegative().safe().default(0) });
export type InsightInput = z.output<typeof insightInput>;

const n = z.number().nonnegative();
const nullable = n.nullable();
const name = z.string();
const next = nullable;
const ended = z.object({ questId: name, name, kind: z.enum(["quest", "outpost"]), ending: z.string(), at: n, durationMs: nullable, usd: nullable });
const idea = z.object({ id: name, title: name, detail: name, label: name, path: name });
const attention = z.object({ week: name, opened: n, card: n, slack: n, thread: n, other: n });
const time = z.object({ working: n, waiting: n, held: n, paused: n });
const party = z.object({ job: name, hires: n, done: n, verified: n, rejected: n, models: z.array(name) });
const guard = z.object({ label: name, held: n, approved: n, declined: n, used: n, expired: n });
const settingsCards = z.object({ applied: n, declined: n });
const ravens = z.object({ received: n, routed: n, started: n, aside: n, waiting: n, sent: n, failed: n, unconfirmed: n, routeMs: nullable });
const outposts = z.object({ rounds: n, probes: n, changed: n, wakes: n, findings: n });
const keepers = z.object({ failed: n, replaced: n });
const activity = z.object({ key: name, at: n, label: name, text: name, title: name, questId: name.nullable() });
const spendGroup = z.object({ name, usd: n });
const workChain = z.object({ firstMs: nullable, lastMs: nullable, rounds: nullable, reworkRate: nullable, costPerStep: nullable,
  handoffShare: nullable, rejects: z.array(z.object({ job: name, checked: n, rejected: n, rate: n })) });
export type WorkChainMetrics = z.output<typeof workChain>;
export const insightView = z.object({
  collectingSince: nullable, from: n, to: n,
  overview: z.object({
    started: n, completed: n, dropped: n, retired: n, closeMs: nullable, answerMs: nullable, costPerQuest: nullable,
    opened: n, answered: n, withdrawn: n, time, attention: z.array(attention), ideas: z.array(idea), party: z.array(party),
    guard: z.array(guard), settingsCards, ravens, outposts, keepers, workChain: workChain.optional(), ended: z.object({ rows: z.array(ended), next }),
  }).optional(),
  spend: z.object({
    partial: z.boolean(), days: z.array(z.object({ day: name, usd: n })), jobs: z.array(spendGroup), models: z.array(spendGroup),
    quests: z.object({ rows: z.array(z.object({ questId: name, name, usd: nullable, cap: nullable })), next }),
  }).optional(),
  activity: z.object({ rows: z.array(activity), next }).optional(),
});
export type InsightView = z.output<typeof insightView>;
export type InsightOverview = NonNullable<InsightView["overview"]>;

/** A duration in compact units ("2 h 24 min", "3 d 4 h") so a KPI value never wraps; ideas use the same words. */
export function compactDuration(ms: number | null) {
  if (ms === null) return "Not recorded";
  if (ms < 60_000) return "Under a minute";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return [`${Math.floor(minutes / 60)} h`, minutes % 60 ? `${minutes % 60} min` : ""].filter(Boolean).join(" ");
  const hours = Math.floor(minutes % 1440 / 60);
  return [`${Math.floor(minutes / 1440)} d`, hours ? `${hours} h` : ""].filter(Boolean).join(" ");
}
