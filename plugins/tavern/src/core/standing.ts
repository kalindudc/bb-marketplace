export const QUIET_MINUTES = 10;
export const DEFAULT_BLOCKED_MINUTES = 60;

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
  openSteps: boolean;
  blockedSteps: number;
  lastActivityAt: number;
  now: number;
  blockedMinutes: number;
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

export function projectStanding({ now, blockedMinutes, liveness, dropped, state: before, ...facts }: Facts) {
  const idleMs = Math.max(0, now - facts.lastActivityAt);
  const quiet = !facts.keeperActive && facts.openSteps && idleMs >= QUIET_MINUTES * 60_000;
  const state: typeof STANDINGS[number] = facts.closed
    ? facts.quest?.kind === "outpost" || before === "Retired" ? "Retired" : dropped || before === "Dropped" ? "Dropped" : "Done"
    : liveness === "Archived" ? "Keeper archived"
    : facts.openAsks > 0 ? "Needs you"
    : facts.keeperFailed || facts.blockedSteps > 0 ||
      (!facts.paused && !facts.keeperActive && facts.openSteps && idleMs >= blockedMinutes * 60_000) ? "Blocked"
    : facts.paused ? "Paused"
    : facts.quest?.kind === "outpost" && !facts.keeperActive && !facts.openSteps ? "Idle" : "On track";
  const { quest: _quest, ...standing } = facts;
  return { ...standing, state, quiet };
}
