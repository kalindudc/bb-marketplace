import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "./db.ts";

export type VerdictInput = {
  result: "verified" | "rejected"; commit: string; maker: ThreadId; entry?: string; deliverable?: string;
};

export type Verdict = VerdictInput & {
  id: string; questId: QuestId; checker: ThreadId; checkerFamily: string; makerFamily: string;
  evidence: string; makerConfirmed: boolean; tree: string;
};

export function independence(checkerFamily: string, makerFamily: string, makerConfirmed: boolean) {
  if (!makerConfirmed) return "maker unconfirmed";
  if (checkerFamily === "unknown" || makerFamily === "unknown") return "unknown family";
  return checkerFamily === makerFamily ? "same family" : "independent";
}

export function insertVerdict(db: Database, verdict: Verdict): void {
  const { id, questId, checker, maker, commit, checkerFamily, makerFamily, result, evidence, entry, deliverable, makerConfirmed, tree } = verdict;
  db.prepare(`INSERT INTO verdicts (id, quest_id, checker_thread_id, maker_thread_id, commit_sha,
    checker_model_family, maker_model_family, result, evidence, journal_entry, deliverable, maker_confirmed, tree_sha)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, questId, checker, maker, commit, checkerFamily, makerFamily, result, JSON.stringify(evidence),
      entry ?? null, deliverable ?? null, makerConfirmed ? 1 : 0, tree);
}
