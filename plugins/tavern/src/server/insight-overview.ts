import { compactDuration, DAY_MS, type InsightOverview } from "../core/insights.ts";
import { JOBS, type WorkerJob } from "../core/jobs.ts";
import { plainWords } from "../core/plain-words.ts";

export type InsightEvent = {
  id: number; at: number; questId: string; kind: string; ref: string | null;
};
export const phaseKinds = ["quest-started", "quest-adopted", "quest-reopened", "quest-closed", "quest-paused", "quest-resumed",
  "ask-opened", "ask-answered", "ask-withdrawn", "held-act-waiting", "held-act-approved", "held-act-declined", "held-act-expired", "held-act-refused-at-use"];
const hour = DAY_MS / 24;
const SLOW_ANSWER_MS = hour; // A median this long makes Slack worth considering when it is not set up.
const REPEAT_APPROVALS = 3; // A repeat pattern should justify reviewing a rule, not a one-off decision.
const MIN_CHECKS = 3; // One rejected check is not enough to judge a job's setup.
const REJECTION_SHARE = 0.5; // Review a job's setup when at least half of its recorded checks were rejected.
const KEEPER_INTERRUPTS = 2; // A single handoff can be routine.
const SPEND_SHARE = 0.5; // One quest must account for a majority of measured spend to stand out.
const WITHDRAWALS = 3; // Do not recommend changing ask defaults over one abandoned decision.

export function median(values: number[]) {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length === 0 ? null : values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}
export const dateKey = (at: number) => new Date(at).toISOString().slice(0, 10);
function weekOf(at: number) {
  return dateKey(Math.floor(at / DAY_MS) * DAY_MS - (new Date(at).getUTCDay() + 6) % 7 * DAY_MS);
}

export function openTime(events: InsightEvent[], from: number, to: number) {
  const time = { working: 0, waiting: 0, held: 0, paused: 0 };
  const states = new Map<string, { at: number; open: boolean; paused: boolean; asks: Set<string>; holds: Set<string> }>();
  function accrue(state: NonNullable<ReturnType<typeof states.get>>, at: number) {
    if (state.open) time[state.paused ? "paused" : state.holds.size ? "held" : state.asks.size ? "waiting" : "working"] +=
      Math.max(0, at - Math.max(state.at, from));
    state.at = at;
  }
  for (const { questId, kind, at, ref } of events) {
    let state = states.get(questId);
    if (!state) {
      state = { at, open: false, paused: false, asks: new Set(), holds: new Set() };
      states.set(questId, state);
    }
    accrue(state, at);
    if (kind === "quest-started" || kind === "quest-adopted" || kind === "quest-reopened") state.open = true;
    else if (kind === "quest-closed") {
      state.open = false;
      state.paused = false;
      state.asks.clear();
      state.holds.clear();
    } else if (kind === "quest-paused" || kind === "quest-resumed") state.paused = kind === "quest-paused";
    else if (ref && kind === "ask-opened") state.asks.add(ref);
    else if (ref && (kind === "ask-answered" || kind === "ask-withdrawn")) state.asks.delete(ref);
    else if (ref && kind === "held-act-waiting") state.holds.add(ref);
    else if (ref && kind.startsWith("held-act-")) state.holds.delete(ref);
  }
  for (const state of states.values()) accrue(state, to);
  return time;
}

export function attention(events: { at: number; kind: string; by: string | null; surface: string | null; created: number | null }[], from: number, to: number) {
  const weeks = new Map<string, InsightOverview["attention"][number]>();
  const waits: number[] = [];
  let answered = 0, opened = 0, withdrawn = 0;
  for (let at = from; weekOf(at) <= weekOf(to - 1); at += 7 * DAY_MS) {
    const week = weekOf(at);
    weeks.set(week, { week, opened: 0, card: 0, slack: 0, thread: 0, other: 0 });
  }
  for (const row of events) {
    const week = weeks.get(weekOf(row.at))!;
    if (row.kind === "ask-opened") { week.opened++; opened++; }
    else if (row.kind === "ask-withdrawn") withdrawn++;
    else if (row.by === "user") {
      const { surface, at, created } = row;
      week[surface === "card" || surface === "slack" || surface === "thread" ? surface : "other"]++;
      answered++;
      if (created !== null && created <= at) waits.push(at - created);
    }
  }
  return { opened, answered, withdrawn, answerMs: median(waits), attention: [...weeks.values()] };
}

export const jobName = (job: string) => JOBS[job as WorkerJob]?.label ?? (job === "keeper" ? "Keeper" : "Other work");
const actNames: Record<string, string> = {
  merge: "Merge", production: "Production or shared-state write", credential: "Credential access", "cluster-write": "Cluster write",
  "sends-as-you": "Send as you", destructive: "Destructive change", publish: "Publish", deploy: "Deploy",
};
const actName = (kind: string | null) => kind && Object.hasOwn(actNames, kind) ? actNames[kind] : "Other command";

export function party(rows: { job: string; hires: number; done: number; verified: number; rejected: number; model: string | null }[]) {
  const jobs = new Map<string, Omit<InsightOverview["party"][number], "models"> & { models: Set<string> }>();
  for (const row of rows) {
    const job = jobs.get(row.job) ?? { job: jobName(row.job), hires: 0, done: 0, verified: 0, rejected: 0, models: new Set<string>() };
    jobs.set(row.job, job);
    job.hires += row.hires;
    job.done += row.done;
    job.verified += row.verified;
    job.rejected += row.rejected;
    const model = row.model && row.model !== "unknown" && plainWords(row.model);
    if (model) job.models.add(model);
  }
  return [...jobs.values()].map(({ models, ...job }) => ({ ...job, models: [...models].sort() }));
}

export function guard(rows: { act: string | null; state: string; count: number; yours: number }[]) {
  const guard = new Map<string, InsightOverview["guard"][number]>();
  const approvals = new Map<string, number>();
  for (const { act, state, count, yours } of rows) {
    const label = actName(act);
    const row = guard.get(label) ?? { label, held: 0, approved: 0, declined: 0, used: 0, expired: 0 };
    guard.set(label, row);
    if (state === "waiting") row.held += count;
    else if (state === "approved") {
      row.approved += count;
      if (act && Object.hasOwn(actNames, act)) approvals.set(label, (approvals.get(label) ?? 0) + yours);
    } else if (state === "declined" || state === "used" || state === "expired") row[state] += count;
  }
  return { guard: [...guard.values()], repeated: [...approvals].sort((a, b) => b[1] - a[1])[0] };
}

export function ideas({ view, ravenEnabled, repeated, probe, largest }: {
  view: Omit<InsightOverview, "ideas">; ravenEnabled: boolean; repeated?: [string, number];
  probe?: { name: string; rounds: number }; largest?: { questId: string; name: string; share: number };
}) {
  const ideas: InsightOverview["ideas"] = [];
  if (repeated && repeated[1] >= REPEAT_APPROVALS) ideas.push({ id: "guard-repeat",
    title: `You approved the same kind of command ${repeated[1]} times: ${repeated[0]}.`,
    detail: "Review which commands need you and which a Keeper can decide. Opening Settings does not change the guard.",
    label: "Open approvals", path: "settings/approvals" });
  if (!ravenEnabled && view.answerMs !== null && view.answerMs > SLOW_ANSWER_MS) ideas.push({ id: "raven-wait",
    title: `Your median answer took ${compactDuration(view.answerMs)} with ravens off.`,
    detail: "Set up ravens to answer ordinary asks from Slack.", label: "Open raven settings", path: "settings/ravens" });
  if (probe) ideas.push({ id: "outpost-probe", title: `${probe.name} ran ${probe.rounds} model ${probe.rounds === 1 ? "check" : "checks"} and has no probe configured.`,
    detail: "Use a read-only probe for a check that does not need a model, such as counting new reports.",
    label: "Open outpost settings", path: "settings/outposts" });
  for (const { job, verified, rejected } of view.party) {
    const checks = verified + rejected;
    if (checks >= MIN_CHECKS && rejected / checks >= REJECTION_SHARE) ideas.push({ id: `warden-rejections:${job}`,
      title: `Wardens rejected ${rejected} of ${checks} checks of ${job} work.`,
      detail: "Review the model for this job and give workers clearer evidence to check before handing over.",
      label: "Open worker models", path: "settings/workers" });
  }
  if (view.keepers.failed + view.keepers.replaced >= KEEPER_INTERRUPTS) ideas.push({ id: "keeper-reliability",
    title: `Tavern recorded ${view.keepers.failed} Keeper ${view.keepers.failed === 1 ? "error" : "errors"} and ${view.keepers.replaced} ${view.keepers.replaced === 1 ? "handoff" : "handoffs"}.`,
    detail: "Review which model runs Keepers if the interruptions were not planned.", label: "Open Keeper settings", path: "settings/quests" });
  if (largest && largest.share > SPEND_SHARE) ideas.push({ id: "spend-share",
    title: `${largest.name} accounted for ${Math.round(largest.share * 100)}% of measured quest spend.`,
    detail: "Open the quest to review what it spent and its cap.", label: "Open this quest", path: `quest/${largest.questId}` });
  if (view.withdrawn >= WITHDRAWALS) ideas.push({ id: "withdrawn-asks", title: `${view.withdrawn} asks were withdrawn before you answered.`,
    detail: "Review when ordinary asks can use a default instead of interrupting you.", label: "Open ask settings", path: "settings/asks" });
  return ideas;
}
