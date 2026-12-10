import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "./db.ts";

export type VerdictInput = {
  result: "verified" | "rejected"; commit: string; maker: ThreadId; entry?: string; deliverable?: string;
};

export type Verdict = VerdictInput & {
  id: string; questId: QuestId; checker: ThreadId; checkerFamily: string; makerFamily: string;
  evidence: string; makerConfirmed: boolean; tree: string;
  at?: number; workItem?: string; supersedes?: string;
};

export function independence(checkerFamily: string, makerFamily: string, makerConfirmed: boolean) {
  if (!makerConfirmed) return "maker unconfirmed";
  if (checkerFamily === "unknown" || makerFamily === "unknown") return "unknown family";
  return checkerFamily === makerFamily ? "same family" : "independent";
}

export function insertVerdict(db: Database, verdict: Verdict): void {
  const { id, questId, checker, maker, commit, checkerFamily, makerFamily, result, evidence, entry, deliverable, makerConfirmed, tree,
    at, workItem, supersedes } = verdict;
  db.prepare(`INSERT INTO verdicts (id, quest_id, checker_thread_id, maker_thread_id, commit_sha,
    checker_model_family, maker_model_family, result, evidence, journal_entry, deliverable, maker_confirmed, tree_sha, at, work_item, supersedes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, questId, checker, maker, commit, checkerFamily, makerFamily, result, JSON.stringify(evidence),
      entry ?? null, deliverable ?? null, makerConfirmed ? 1 : 0, tree, at ?? null, workItem ?? null, supersedes ?? null);
}

export const observedHead = `(SELECT e.change_head FROM forge_events e WHERE e.quest_id = w.quest_id AND e.item = w.id
  AND e.change_head IS NOT NULL ORDER BY e.observed_at DESC, e.rowid DESC LIMIT 1)`;

export function verdictLineage(db: Database, questId: QuestId, { maker, commit, entry, deliverable }: VerdictInput, recheckOf?: string) {
  const matching = db.prepare<[QuestId, string], string>(`SELECT w.id FROM work_items w
    WHERE w.quest_id = ? AND w.kind = 'pr' AND ${observedHead} = ? LIMIT 2`).pluck().all(questId, commit);
  const workItem = matching.length === 1 ? matching[0] : undefined;
  const supersedes = db.prepare<Record<string, string | null>, string>(`SELECT v.id FROM verdicts v
    WHERE v.quest_id = @questId AND v.maker_thread_id = @maker AND (
      (@workItem IS NOT NULL AND v.work_item = @workItem)
      OR ((@workItem IS NULL OR v.work_item IS NULL) AND (v.journal_entry = @entry OR v.deliverable = @deliverable
        OR v.commit_sha = @commit OR v.id = @recheckOf))) ORDER BY v.rowid DESC LIMIT 1`).pluck()
    .get({ questId, maker, commit, entry: entry ?? null, deliverable: deliverable ?? null, workItem: workItem ?? null, recheckOf: recheckOf ?? null });
  return { workItem, supersedes };
}
