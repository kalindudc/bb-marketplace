import type { QuestId } from "../core/ids.ts";
import { firstLedgerMessage, ledgerPage, LEDGER_PAGE_SIZE, LEDGER_SECTIONS, type LedgerSection } from "../core/ledger.ts";
import { PLAN_SECTIONS } from "../core/plan.ts";
import type { Database } from "./db.ts";
import { readQuest } from "./quests.ts";
import { readPlan } from "./plans.ts";

const sections = {
  asks: "SELECT id, question, options, recommendation, meanwhile, version, held_act_id AS heldActId, answer FROM asks WHERE quest_id = ? ORDER BY answer IS NOT NULL, rowid DESC",
  held: `SELECT id, kind, target, actor_thread_id AS actorThreadId, approver, state, checked_by AS checkedBy
    FROM held_acts WHERE quest_id = ? ORDER BY state NOT IN ('waiting', 'escalated'), rowid DESC`,
  workers: `SELECT thread_id AS threadId, job, name, model_family AS modelFamily, state
    FROM workers WHERE quest_id = ? ORDER BY rowid DESC`,
  verdicts: `SELECT id, checker_thread_id AS checkerThreadId, maker_thread_id AS makerThreadId, commit_sha AS "commit",
    checker_model_family AS checkerFamily, maker_model_family AS makerFamily, result, evidence
    FROM verdicts WHERE quest_id = ? ORDER BY rowid DESC`,
  history: "SELECT at, kind, detail FROM history WHERE quest_id = ? ORDER BY id DESC",
} satisfies Record<Exclude<LedgerSection, "plan">, string>;

export function readLedger(db: Database, questId: QuestId, section: LedgerSection, offset = 0, size = LEDGER_PAGE_SIZE) {
  if (section === "plan") {
    const plan = readPlan(db, questId);
    const items = PLAN_SECTIONS.flatMap((key) => plan[key].map((item) => ({ section: key, ...item })));
    return { section, quest: readQuest(db, questId), changeCount: plan.changeCount,
      ...ledgerPage(items.slice(offset, offset + size + 1), offset, size) };
  }
  const rows = db.prepare<[QuestId, number, number], Record<string, unknown>>(
    `${sections[section]} LIMIT ? OFFSET ?`,
  ).all(questId, size + 1, offset).map((row) => {
    for (const field of ["options", "evidence", "detail"]) {
      const value = row[field];
      if (typeof value === "string") row[field] = JSON.parse(value);
    }
    return row;
  });
  return { section, ...ledgerPage(rows, offset, size) };
}

export function readFirstLedgerMessage(db: Database, questId: QuestId): string {
  const quest = readQuest(db, questId);
  if (!quest) throw new Error("Quest not found.");
  const pages = Object.fromEntries(LEDGER_SECTIONS.filter((section) => section !== "plan")
    .map((section) => [section, readLedger(db, questId, section).items]));
  return firstLedgerMessage(quest, readPlan(db, questId), pages);
}

export function observedCloseFacts(db: Database, questId: QuestId) {
  return {
    verdicts: db.prepare(`SELECT id, commit_sha AS "commit", result FROM verdicts WHERE quest_id = ? ORDER BY rowid`).all(questId),
    usedGrants: db.prepare(`SELECT id, kind, target FROM held_acts WHERE quest_id = ? AND state = 'used' ORDER BY rowid`).all(questId),
  };
}

export function countOpenAsks(db: Database, questId: QuestId): number {
  return db.prepare<[QuestId, QuestId], number>(`
    SELECT (SELECT COUNT(*) FROM asks WHERE quest_id = ? AND answer IS NULL)
      + (SELECT COUNT(*) FROM held_acts h WHERE h.quest_id = ? AND h.approver = 'user'
        AND h.state IN ('waiting', 'escalated')
        AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.quest_id = h.quest_id AND a.held_act_id = h.id AND a.answer IS NULL))
  `).pluck().get(questId, questId)!;
}
