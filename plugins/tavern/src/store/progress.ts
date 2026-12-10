import type { QuestId, ThreadId } from "../core/ids.ts";
import { journalOrder, progress } from "../core/journal.ts";
import { isMerged } from "../core/work.ts";
import type { Database } from "./db.ts";
import type { JournalStore } from "./journal.ts";
import { readPlan } from "./plans.ts";
import { readSlot } from "./slots.ts";
import { independence } from "./verdicts.ts";
import { readWork, type WorkItem } from "./work.ts";

const verifiedVerdict = "result = 'verified' AND maker_confirmed = 1";

export type VerdictBacking = { kind: "verdict"; id: string; commit: string; maker: ThreadId;
  checker: string | null; family: string; sameFamily: boolean; currentHead?: string };

export function backing(db: Database, questId: QuestId, evidence: string) {
  if (evidence.toLowerCase() === "not met") return null;
  const verdict = db.prepare<[QuestId, string], Omit<VerdictBacking, "kind" | "sameFamily"> & { makerFamily: string }>(`
    SELECT v.id, v.commit_sha AS "commit", v.maker_thread_id AS maker, w.name AS checker,
      v.checker_model_family AS family, v.maker_model_family AS makerFamily
    FROM verdicts v LEFT JOIN workers w ON w.quest_id = v.quest_id AND w.thread_id = v.checker_thread_id
    WHERE v.quest_id = ? AND v.id = ? AND ${verifiedVerdict}
  `).get(questId, evidence);
  if (verdict) {
    const { makerFamily, ...proof } = verdict;
    const backing: VerdictBacking = { kind: "verdict", ...proof, sameFamily: independence(proof.family, makerFamily, true) === "same family" };
    return backing;
  }
  const work = readWork(db, questId, evidence);
  if (work && isMerged(work)) return { kind: "work" as const, id: work.id, state: work.state, title: work.title, url: work.url };
  return null;
}

export function doneWhenProgress(db: Database, questId: QuestId, claims?: Map<string, string>) {
  const refs = new Map(db.prepare<[QuestId], { id: string; text: string; evidence: string }>(`
    SELECT criterion AS id, text, evidence FROM done_when_evidence WHERE quest_id = ?
  `).all(questId).map(row => [row.id, row]));
  return readPlan(db, questId).doneWhen.map(({ id, text }) => {
    const saved = refs.get(id);
    const reference = claims ? claims.get(id) : saved?.text === text ? saved.evidence : undefined;
    return { id, text, backing: reference ? backing(db, questId, reference) : null };
  });
}

export function evidenceIsCurrent({ backing }: ReturnType<typeof doneWhenProgress>[number]) {
  return !!backing && !(backing.kind === "verdict" && backing.currentHead);
}

export function setDoneWhenEvidence(db: Database, questId: QuestId, id: string, evidence: string) {
  const criterion = readPlan(db, questId).doneWhen.find(row => row.id === id);
  if (!criterion) throw new Error("Choose a done-when item from the current plan.");
  if (!backing(db, questId, evidence) && !readWork(db, questId, evidence) && evidence.toLowerCase() !== "not met") {
    throw new Error("Use the ID of a verified Warden verdict, a quest work item, or 'not met'.");
  }
  const result = db.prepare(`INSERT INTO done_when_evidence (quest_id, criterion, text, evidence)
    VALUES (?, ?, ?, ?) ON CONFLICT(quest_id, criterion)
    DO UPDATE SET text = excluded.text, evidence = excluded.evidence
    WHERE text <> excluded.text OR evidence <> excluded.evidence`).run(questId, id, criterion.text, evidence);
  return result.changes > 0;
}

export function questProgress(db: Database, journal: JournalStore, questId: QuestId) {
  const keeper = readSlot(db, questId);
  if (!keeper) throw new Error("Quest not found.");
  const steps = journalOrder(journal.read(keeper.threadId));
  const items = db.prepare<[QuestId], { id: string; step: string; state: string }>(
    "SELECT id, step, state FROM work_items WHERE quest_id = ? AND step IS NOT NULL ORDER BY id",
  ).all(questId);
  const byStep = new Map<string, typeof items>();
  for (const item of items) {
    const list = byStep.get(item.step);
    if (list) list.push(item);
    else byStep.set(item.step, [item]);
  }
  const workers = db.prepare<[QuestId], { threadId: ThreadId; name: string }>(`
    SELECT thread_id AS threadId, name FROM workers WHERE quest_id = ? ORDER BY rowid
  `).all(questId).map(worker => {
    const entries = journal.read(worker.threadId);
    const doing = entries.filter(row => row.status === "doing").length;
    const { next, ...counts } = progress(entries);
    return { ...worker, ...counts, doing, current: next && { id: next.id, text: next.text, state: next.status } };
  });
  return { steps: steps.map(({ id, text, status }) => ({ id, text, status, work: byStep.get(id) ?? [] })),
    workers, doneWhen: doneWhenProgress(db, questId) };
}

export function completionProofs(db: Database, questId: QuestId) {
  const keeper = readSlot(db, questId);
  if (!keeper) throw new Error("Quest not found.");
  const verdicts = db.prepare<[QuestId], { id: string; threadId: ThreadId; checker: string | null }>(`
    SELECT v.id, v.checker_thread_id AS threadId, w.name AS checker FROM verdicts v LEFT JOIN workers w
      ON w.quest_id = v.quest_id AND w.thread_id = v.checker_thread_id
    WHERE v.quest_id = ? AND ${verifiedVerdict} ORDER BY v.rowid
  `).all(questId).map((proof, index) => ({ ...proof, kind: "verdict" as const, number: index + 1 }));
  const verdictIds = new Set(verdicts.map(({ id }) => id));
  const work = db.prepare<[QuestId], Pick<WorkItem, "id" | "kind" | "title" | "state" | "url" | "owner">>(`
    SELECT id, kind, title, state, url, owner_thread_id AS owner FROM work_items WHERE quest_id = ? ORDER BY rowid
  `).all(questId).filter(item => isMerged(item) && !verdictIds.has(item.id))
    .map(({ id, title, state, url, owner }) => ({ kind: "work" as const, id, title, state, url, threadId: owner ?? keeper.threadId }));
  return [...verdicts, ...work];
}
