import { compactDuration } from "./insights.ts";
import { plainWords } from "./plain-words.ts";
import { withinBytes } from "./text.ts";

export const QUIET_MINUTES = 10;
export const DEFAULT_BLOCKED_MINUTES = 60;
export const DEFAULT_STANDING_REASON_BYTES = 180;

export type WaitingWork = { kind: "review" | "checks" | "merge" | "deploy"; subject: string; since?: number };

type Facts = {
  closed: boolean;
  dropped?: boolean;
  state?: typeof STANDINGS[number];
  quest?: { kind: string };
  openAsks: number;
  paused: boolean;
  keeperFailed: boolean;
  liveness?: string;
  keeperActive: boolean;
  keeperIdle?: boolean;
  openSteps: boolean;
  blockedSteps: number;
  lastActivityAt: number;
  now: number;
  blockedMinutes: number;
  keeperName?: string;
  failure?: string;
  blockedStep?: { text: string; notes: string };
  openStepCount?: number;
  changesRequested?: string;
  waitingWork?: WaitingWork;
  allPaused?: boolean;
  activity?: string;
  reasonBytes?: number;
};

export const ENDED_STATES = ["Done", "Dropped", "Retired"] as const;
export const isEnded = (state: string) => (ENDED_STATES as readonly string[]).includes(state);

/** "9 completed, 8 dropped, 1 retired": a retired outpost is neither completed nor dropped. Empty parts are left out. */
export function endingCounts(rows: readonly { state: string }[]) {
  const count = (state: string) => rows.filter(row => row.state === state).length;
  const parts = [[count("Done"), "completed"], [count("Dropped"), "dropped"], [count("Retired"), "retired"]] as const;
  return parts.filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`).join(", ") || "0 completed";
}

export type Standing = ReturnType<typeof projectStanding>;

export const STANDINGS = ["Done", "Dropped", "Retired", "Needs you", "Blocked", "Paused", "On track", "Idle", "Keeper archived"] as const;

export const standingText = ({ state, reason }: Pick<Standing, "state" | "reason">) => `${state}: ${reason}`;

export function turnFailureReason(category: string | null | undefined) {
  switch (category) {
    case "rate-limit": return "the model hit its rate limit";
    case "unauthorized": return "bb could not sign in to its model";
    case "connection-failed": case "stream-disconnected": return "bb lost its connection to the model";
    case "overloaded": return "the model was overloaded";
    default: return undefined;
  }
}

const line = (text: string) => plainWords(text).replace(/\s+/g, " ").trim();
const waitingWords = {
  review: (subject: string) => `Waiting on review of ${subject}`,
  checks: (subject: string) => `Waiting on checks for ${subject}`,
  merge: (subject: string) => `Waiting for ${subject} to merge`,
  deploy: (subject: string) => `Waiting to deploy ${subject}`,
} satisfies Record<WaitingWork["kind"], (subject: string) => string>;

export function projectStanding({
  now, blockedMinutes, liveness, dropped, state: before, quest, keeperName, keeperIdle, failure, blockedStep,
  openStepCount, changesRequested, waitingWork, allPaused, activity, reasonBytes = DEFAULT_STANDING_REASON_BYTES, ...facts
}: Facts) {
  const idleMs = Math.max(0, now - facts.lastActivityAt);
  const idle = keeperIdle ?? !facts.keeperActive;
  const quiet = !waitingWork && idle && facts.openSteps && idleMs >= QUIET_MINUTES * 60_000;
  const keeper = (keeperName && line(keeperName)) || "The Keeper";
  const result = (state: typeof STANDINGS[number], reason: string) => ({ ...facts, state, reason: withinBytes(reason, reasonBytes), quiet });
  if (facts.closed) {
    if (quest?.kind === "outpost" || before === "Retired") return result("Retired", "Outpost retired");
    return dropped || before === "Dropped" ? result("Dropped", "Quest dropped") : result("Done", "Quest closed");
  }
  if (liveness === "Archived") return result("Keeper archived", `${keeper}'s thread is archived`);
  if (facts.openAsks) return result("Needs you", facts.openAsks === 1 ? "1 ask needs you" : `${facts.openAsks} asks need you`);
  if (facts.keeperFailed) return result("Blocked", failure === "unavailable" ? `${keeper}'s thread is unavailable`
    : `${keeper}'s last turn failed${failure ? `: ${failure}` : ""}`);
  if (facts.blockedSteps) {
    const name = blockedStep && line(blockedStep.text);
    const note = blockedStep && line(blockedStep.notes);
    return result("Blocked", name ? `Step '${name}' is blocked${note ? `: ${note}` : ""}`
      : facts.blockedSteps === 1 ? "A step is blocked" : `${facts.blockedSteps} steps are blocked`);
  }
  if (changesRequested) return result("Blocked", `Changes requested on ${line(changesRequested) || "a pull request"}`);
  if (facts.paused) return result("Paused", allPaused ? "You paused Tavern" : "Paused by you");
  if (facts.keeperActive) return result("On track", `${keeper} is working`);
  if (waitingWork) {
    const waiting = waitingWords[waitingWork.kind](line(waitingWork.subject) || "this change");
    const elapsed = waitingWork.since === undefined ? "" : compactDuration(Math.floor(Math.max(0, now - waitingWork.since) / 60_000) * 60_000).toLowerCase();
    return result("On track", elapsed ? `${waiting} (${elapsed})` : waiting);
  }
  if (!idle) return result("On track", `Waiting for ${keeper === "The Keeper" ? "the Keeper" : keeper}'s next turn`);
  if (facts.openSteps && idleMs >= blockedMinutes * 60_000) {
    const elapsed = compactDuration(Math.floor(idleMs / 60_000) * 60_000).toLowerCase();
    const count = openStepCount === undefined ? "work still open" : `${openStepCount} open ${openStepCount === 1 ? "step" : "steps"}`;
    return result("Blocked", `No activity for ${elapsed}, with ${count}`);
  }
  if (quest?.kind === "outpost" && !facts.openSteps) return result("Idle", "No round is running");
  return result("On track", (activity && line(activity)) || (facts.openSteps ? "Work remains open" : "No open steps"));
}
