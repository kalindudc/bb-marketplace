export type WorkerRetention = {
  running?: boolean;
  queued?: boolean;
  standing?: boolean;
  watch?: boolean;
  work?: string | null;
  recheck?: boolean;
  verdictDue?: boolean;
  ask?: boolean;
  held?: boolean;
  archiveIssue?: boolean;
  reported: boolean;
  keep?: { reason: string; until: number };
};

export function workerRetention(facts: WorkerRetention, now: number): string | null {
  if (facts.running) return "Running";
  if (facts.queued) return "Input queued";
  if (facts.archiveIssue) return "Archive needs attention";
  if (facts.standing) return "Standing worker";
  if (facts.watch) return "Watch scheduled";
  if (facts.work) return facts.work;
  if (facts.recheck) return "Re-check due";
  if (facts.verdictDue) return "Verdict not reported";
  if (facts.ask) return "Open ask";
  if (facts.held) return "Act awaiting approval";
  if (facts.keep && facts.keep.until > now) {
    const minutes = Math.ceil((facts.keep.until - now) / 60_000);
    const remaining = minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
    return `Kept: ${facts.keep.reason} (${remaining} left)`;
  }
  return facts.reported ? null : "Report still needed";
}
