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

export function endingCounts(rows: readonly { state: string }[]) {
  const dropped = rows.filter(row => row.state === "Dropped").length;
  return `${rows.length - dropped} completed, ${dropped} dropped`;
}

export type Standing = ReturnType<typeof projectStanding>;

export const STANDINGS = ["Done", "Dropped", "Needs you", "Blocked", "Paused", "On track", "Idle", "Keeper archived"] as const;

export function projectStanding({ now, blockedMinutes, liveness, dropped, state: before, ...facts }: Facts) {
  const idleMs = Math.max(0, now - facts.lastActivityAt);
  const quiet = !facts.keeperActive && facts.openSteps && idleMs >= QUIET_MINUTES * 60_000;
  const state: typeof STANDINGS[number] = facts.closed ? dropped || before === "Dropped" ? "Dropped" : "Done"
    : liveness === "Archived" ? "Keeper archived"
    : facts.openAsks > 0 ? "Needs you"
    : facts.keeperFailed || facts.blockedSteps > 0 ||
      (!facts.paused && !facts.keeperActive && facts.openSteps && idleMs >= blockedMinutes * 60_000) ? "Blocked"
    : facts.paused ? "Paused"
    : facts.quest?.kind === "outpost" && !facts.keeperActive && !facts.openSteps ? "Idle" : "On track";
  const { quest: _quest, ...standing } = facts;
  return { ...standing, state, quiet };
}
