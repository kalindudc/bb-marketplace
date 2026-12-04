import type { QuestId, ThreadId } from "../core/ids.ts";
import { firstLedgerMessage, ledgerPage, LEDGER_PAGE_SIZE, type LedgerSection } from "../core/ledger.ts";
import { PLAN_SECTIONS } from "../core/plan.ts";
import type { Database } from "./db.ts";
import { readQuest } from "./quests.ts";
import { readPlan } from "./plans.ts";
import { independence } from "./verdicts.ts";
import { workerBrief } from "./workers.ts";

const openAsks = `FROM asks a LEFT JOIN held_acts h ON h.id = a.held_act_id
  WHERE a.quest_id = ? AND a.answer IS NULL AND a.withdrawn_reason IS NULL
    AND EXISTS (SELECT 1 FROM quests q WHERE q.quest_id = a.quest_id AND q.state = 'open')
    AND (a.held_act_id IS NULL OR h.state IN ('waiting', 'escalated'))`;

const sections = {
  asks: `SELECT id, asker, asker_thread_id AS threadId, created_at AS createdAt, question, why, options,
    CAST(recommendation AS INTEGER) AS recommendation, meanwhile, default_at AS defaultAt,
    version, held_act_id AS heldActId, answer, withdrawn_reason AS withdrawnReason, replaced_by AS replacedBy
    FROM asks WHERE quest_id = ? ORDER BY answer IS NOT NULL OR withdrawn_reason IS NOT NULL, rowid DESC`,
  held: `SELECT id, kind, target, actor_thread_id AS actorThreadId, approver, state, checked_by AS checkedBy
    FROM held_acts WHERE quest_id = ? ORDER BY state NOT IN ('waiting', 'escalated'), rowid DESC`,
  workers: `SELECT thread_id AS threadId, job, name, model_family AS modelFamily, state
    FROM workers WHERE quest_id = ? ORDER BY rowid DESC`,
  verdicts: `SELECT id, checker_thread_id AS checkerThreadId, maker_thread_id AS makerThreadId, commit_sha AS "commit",
    checker_model_family AS checkerFamily, maker_model_family AS makerFamily, maker_confirmed AS makerConfirmed,
    result, evidence, journal_entry AS journalEntry, deliverable
    FROM verdicts WHERE quest_id = ? ORDER BY rowid DESC`,
  history: "SELECT at, kind, detail FROM history WHERE quest_id = ? ORDER BY id DESC",
} satisfies Record<Exclude<LedgerSection, "plan">, string>;

export function readLedger(
  db: Database, questId: QuestId, section: LedgerSection, offset = 0, size = LEDGER_PAGE_SIZE, openOnly = false,
) {
  if (section === "plan") {
    const plan = readPlan(db, questId);
    const items = PLAN_SECTIONS.flatMap((key) => plan[key].map((item) => ({ section: key, ...item })));
    return { section, quest: readQuest(db, questId), changeCount: plan.changeCount,
      ...ledgerPage(items.slice(offset, offset + size + 1), offset, size) };
  }
  const sql = openOnly && section === "asks"
    ? `SELECT a.id, a.question, a.version ${openAsks} ORDER BY a.rowid DESC`
    : openOnly && section === "held"
      ? "SELECT id, kind, target, state FROM held_acts WHERE quest_id = ? AND state IN ('waiting', 'escalated') ORDER BY rowid DESC"
      : sections[section];
  const rows = db.prepare<[QuestId, number, number], Record<string, unknown>>(
    `${sql} LIMIT ? OFFSET ?`,
  ).all(questId, size + 1, offset).map((row) => {
    for (const field of ["options", "answer", "evidence", "detail"]) {
      const value = row[field];
      if (typeof value === "string") row[field] = JSON.parse(value);
    }
    if (section === "verdicts") {
      row.independence = independence(String(row.checkerFamily), String(row.makerFamily), row.makerConfirmed === 1);
      delete row.makerConfirmed;
    }
    return row;
  });
  return { section, ...ledgerPage(rows, offset, size) };
}

export function readWorkerLedger(db: Database, threadId: ThreadId, questId: QuestId, section: LedgerSection, offset: number) {
  if (section !== "plan" && section !== "asks" && section !== "held") {
    throw new Error("Workers can read their brief, plan, open asks and held acts.");
  }
  return { brief: workerBrief(db, threadId), ...readLedger(db, questId, section, offset, LEDGER_PAGE_SIZE, true) };
}

export function readFirstLedgerMessage(
  db: Database, questId: QuestId, handoff?: Parameters<typeof firstLedgerMessage>[3], limits?: Parameters<typeof firstLedgerMessage>[4],
): string {
  const quest = readQuest(db, questId);
  if (!quest) throw new Error("Quest not found.");
  const pages = Object.fromEntries((["asks", "held", "workers", "verdicts", "history"] as const)
    .map((section) => [section, readLedger(db, questId, section, 0, LEDGER_PAGE_SIZE, section === "asks" || section === "held").items]));
  return firstLedgerMessage(quest, readPlan(db, questId), pages, handoff, limits);
}

export function observedCloseFacts(db: Database, questId: QuestId) {
  return {
    verdicts: db.prepare(`SELECT id, commit_sha AS "commit", result FROM verdicts WHERE quest_id = ? ORDER BY rowid`).all(questId),
    usedGrants: db.prepare(`SELECT id, kind, target FROM held_acts WHERE quest_id = ? AND state = 'used' ORDER BY rowid`).all(questId),
  };
}

export function countOpenAsks(db: Database, questId: QuestId): number {
  return db.prepare<[QuestId], number>(`SELECT COUNT(*) ${openAsks}`).pluck().get(questId)!;
}
