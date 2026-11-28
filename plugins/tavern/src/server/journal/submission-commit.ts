import type { JournalEntry } from "../../shared/schema";

const namedCommit = /^commit\s+`?([a-f0-9]{7,64})\b/i;

export function evidenceCommit(evidence: JournalEntry["evidence"]): string | undefined {
  for (const item of [...evidence].reverse()) {
    const commit = (item.kind === "note" ? /^([a-f0-9]{7,64})$/i.exec(item.ref.trim())?.[1] : undefined) ??
      namedCommit.exec(item.ref.trim())?.[1] ?? namedCommit.exec(item.detail.trim())?.[1];
    if (commit) return commit.toLowerCase();
  }
}

export function submittedCommit(entry: JournalEntry): string | undefined {
  const subject = entry.submissionSubject;
  if (subject === "uncommitted-primary" || subject === "uncommitted-linked") return;
  return subject ?? evidenceCommit(entry.evidence);
}
