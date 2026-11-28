import type { JournalEntry } from "../../shared/schema";

export function evidenceCommit(evidence: JournalEntry["evidence"]): string | undefined {
  for (const item of [...evidence].reverse()) {
    const commit = (item.kind === "note" ? /^([a-f0-9]{7,64})$/i.exec(item.ref.trim())?.[1] : undefined) ??
      /^commit\s+`?([a-f0-9]{1,64})\b/i.exec(item.ref.trim())?.[1] ??
      /^commit\s+`?([a-f0-9]{1,64})\b/i.exec(item.detail.trim())?.[1];
    if (commit) return commit.toLowerCase();
  }
}

export function submittedCommit(entry: JournalEntry): string | undefined {
  const subject = entry.submissionSubject;
  if (subject === "uncommitted-primary" || subject === "uncommitted-linked") return;
  return subject ?? evidenceCommit(entry.evidence);
}
