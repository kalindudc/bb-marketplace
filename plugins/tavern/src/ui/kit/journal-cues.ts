import type { RefObject } from "react";
import type { JournalNotebook } from "../../server/journal-rpc.ts";
import { useLiveMotion } from "./live-motion.ts";
import { motion } from "./motion.ts";

type Notebook = Pick<JournalNotebook, "entries" | "history">;

export function journalChanges(before: Notebook, now: Notebook) {
  const statuses = new Map(before.entries.map(entry => [entry.id, entry.status]));
  const previousChange = before.history.reduce((id, row) => Math.max(id, row.id), -Infinity);
  const actions = new Map<string, Notebook["history"][number]>();
  const added = new Set<string>();
  for (const change of now.history) {
    if (change.id <= previousChange) continue;
    for (const id of change.entryIds) {
      if (change.action === "add") added.add(id);
      if ((actions.get(id)?.id ?? -Infinity) < change.id) actions.set(id, change);
    }
  }
  return {
    added: now.entries.filter(entry => !statuses.has(entry.id) && added.has(entry.id)),
    verified: now.entries.filter(entry => {
      const change = actions.get(entry.id);
      return entry.status === "verified" && statuses.has(entry.id) && statuses.get(entry.id) !== "verified"
        && change?.action === "verdict" && change.actor === "warden";
    }),
  };
}

export function useJournalCues(threadId: string, journal: Notebook | undefined, root: RefObject<HTMLElement | null>, ready: boolean) {
  const surface = `thread:${threadId}`;
  useLiveMotion(surface, journal, ready && !!journal, before => {
    if (!before || !journal || !root.current) return;
    const { added, verified } = journalChanges(before, journal);
    if (!added.length && !verified.length) return;
    const rows = new Map(Array.from(root.current.querySelectorAll<HTMLElement>(".journal-entry[data-entry]"), el =>
      [el.dataset.entry, el.querySelector(":scope > .journal-row")]));
    for (const { id } of verified) motion.cue(surface, rows.get(id)?.querySelector(".smark.s-verified"), "verified", id);
    for (const { id } of added) motion.cue(surface, rows.get(id), "arrival", id);
  });
}
