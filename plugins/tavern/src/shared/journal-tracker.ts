import { closed } from "../core/journal.ts";
import type { JournalNotebookEntry } from "../server/journal-rpc.ts";

const REPORT_GRACE_MS = 10 * 60_000;
export const delegated = (entry: Pick<JournalNotebookEntry, "owner">) => entry.owner !== null;

type TrackerGroupId = "reported" | "working" | "blocked";
export const TRACKER_GROUPS: Record<TrackerGroupId, { label: string; hint: string }> = {
  reported: { label: "Reported", hint: "The delegate's thread went idle" },
  working: { label: "Working", hint: "Handed over and under way, with nothing reported yet" },
  blocked: { label: "Blocked", hint: "The delegate is blocked; it needs you or something outside" },
};
const groupOf = (entry: JournalNotebookEntry): TrackerGroupId => entry.status === "blocked" || entry.status === "rejected"
  ? "blocked" : entry.ownerIdleSince !== null ? "reported" : "working";

export function trackerGroups(entries: readonly JournalNotebookEntry[]) {
  const open = entries.filter(entry => !closed(entry) && delegated(entry));
  return (Object.keys(TRACKER_GROUPS) as TrackerGroupId[]).map(id => ({
    id, entries: open.filter(entry => groupOf(entry) === id),
  })).filter(group => group.entries.length > 0);
}

export function currency(entries: readonly JournalNotebookEntry[], now: number) {
  const done = entries.flatMap(entry => closed(entry) && entry.doneAt !== null ? [entry.doneAt] : []);
  const open = entries.filter(entry => !closed(entry));
  const created = open.flatMap(entry => entry.createdAt !== null ? [entry.createdAt] : []);
  const waiting = open.flatMap(entry => entry.ownerIdleSince === null ? [] : [entry.ownerIdleSince]);
  return {
    lastDoneAt: done.length ? Math.max(...done) : null,
    oldestOpenAt: created.length ? Math.min(...created) : null,
    reported: waiting.length,
    stale: waiting.some(at => now - at >= REPORT_GRACE_MS),
  };
}
