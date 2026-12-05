export const QUIET_MINUTES = 10;
export const DEFAULT_BLOCKED_MINUTES = 60;

type Facts = {
  closed: boolean;
  openAsks: number;
  paused: boolean;
  keeperFailed: boolean;
  keeperActive: boolean;
  openSteps: boolean;
  blockedSteps: number;
  lastActivityAt: number;
  now: number;
  blockedMinutes: number;
};

export type Standing = ReturnType<typeof projectStanding>;

export const STANDINGS = ["Done", "Needs you", "Blocked", "Paused", "On track"] as const;

export function projectStanding({ now, blockedMinutes, ...facts }: Facts) {
  const idleMs = Math.max(0, now - facts.lastActivityAt);
  const quiet = !facts.keeperActive && facts.openSteps && idleMs >= QUIET_MINUTES * 60_000;
  const state: typeof STANDINGS[number] = facts.closed ? "Done"
    : facts.openAsks > 0 ? "Needs you"
    : facts.keeperFailed || facts.blockedSteps > 0 ||
      (!facts.paused && !facts.keeperActive && facts.openSteps && idleMs >= blockedMinutes * 60_000) ? "Blocked"
    : facts.paused ? "Paused" : "On track";
  return { ...facts, state, quiet };
}
