const ACTION_TEXT = {
  add: "added", start: "started", done: "marked done", block: "blocked", reopen: "reopened",
  note: "added a note to", update: "edited", move: "moved", delete: "deleted", clear: "cleared done",
  undo: "undid the change to", redo: "redid the change to", verdict: "reviewed", change: "changed",
} as const;

export const shortJournalId = (id: string) => id.replace(/^0+/, "").padStart(3, "0");

export function journalActionText({ action, entryIds, title }: {
  action: keyof typeof ACTION_TEXT; entryIds?: string[]; title?: string | null;
}): string {
  if (!entryIds?.length) return "Journal updated.";
  const refs = entryIds.length <= 3 ? entryIds.map(id => `[${shortJournalId(id)}]`).join(", ") : `${entryIds.length} entries`;
  return `${ACTION_TEXT[action]} ${refs}${title ? ` “${title}”` : ""}`;
}
