import type { QuestId, ThreadId } from "../core/ids.ts";
import { firstHomeMessage, firstLedgerMessage, ledgerPage, LEDGER_PAGE_SIZE, type LedgerSection } from "../core/ledger.ts";
import { PLAN_SECTIONS } from "../core/plan.ts";
import type { Database } from "./db.ts";
import { readHistoryPage } from "./history.ts";
import { listQuests, readQuest } from "./quests.ts";
import { readPlan } from "./plans.ts";
import { noteTitles } from "./notes.ts";
import { readCharter } from "./probes.ts";
import { countPendingRavens, pendingRavens } from "./ravens.ts";
import { reportColumns, workerHandoffs } from "./reports.ts";
import { withinBytes } from "../core/text.ts";
import { independence } from "./verdicts.ts";
import { listWakes } from "./wakes.ts";
import { workerBrief } from "./workers.ts";

const openAsks = `FROM asks a LEFT JOIN held_acts h ON h.id = a.held_act_id
  WHERE a.quest_id = ? AND a.answer IS NULL AND a.withdrawn_reason IS NULL
    AND EXISTS (SELECT 1 FROM quests q WHERE q.quest_id = a.quest_id AND q.state = 'open' AND q.retired_at IS NULL)
    AND (a.held_act_id IS NULL OR h.state IN ('waiting', 'escalated'))`;

const sections = {
  asks: `SELECT id, asker, asker_thread_id AS threadId, created_at AS createdAt, question, why, options,
    CAST(recommendation AS INTEGER) AS recommendation, meanwhile, default_at AS defaultAt,
    version, held_act_id AS heldActId, questions, answer, withdrawn_reason AS withdrawnReason, replaced_by AS replacedBy
    FROM asks WHERE quest_id = ? ORDER BY answer IS NOT NULL OR withdrawn_reason IS NOT NULL, rowid DESC`,
  held: `SELECT id, kind, target, actor_thread_id AS actorThreadId, approver, state, checked_by AS checkedBy, exact_act
    FROM held_acts WHERE quest_id = ? ORDER BY state NOT IN ('waiting', 'escalated'), rowid DESC`,
  workers: `SELECT thread_id AS threadId, job, name, model, model_family AS modelFamily, state, round_interval_ms AS roundIntervalMs,
    ended_reason AS endedReason, release_note AS releaseNote FROM workers WHERE quest_id = ? ORDER BY rowid DESC`,
  verdicts: `SELECT id, checker_thread_id AS checkerThreadId, maker_thread_id AS makerThreadId, commit_sha AS "commit", tree_sha AS tree,
    checker_model_family AS checkerFamily, maker_model_family AS makerFamily, maker_confirmed AS makerConfirmed,
    result, COALESCE((SELECT json_quote(r.evidence) FROM reports r WHERE r.verdict_id = v.id), evidence) AS evidence,
    journal_entry AS journalEntry, deliverable, at, work_item AS workItem, supersedes
    FROM verdicts v WHERE quest_id = ? ORDER BY rowid DESC`,
} satisfies Record<Exclude<LedgerSection, "plan" | "wakes" | "notes" | "history">, string>;

export function readLedger(
  db: Database, questId: QuestId, section: LedgerSection | "charter", offset = 0, size = LEDGER_PAGE_SIZE, openOnly = false, worker?: ThreadId,
) {
  if (section === "charter") {
    const outpost = readQuest(db, questId)?.kind === "outpost";
    return { section, charter: outpost ? readCharter(db, questId) : null, ...(outpost ? {} : { note: "This quest is not an outpost, so it has no charter." }),
      changeCount: readPlan(db, questId).changeCount, items: [] };
  }
  if (section === "wakes") {
    return { section, ...listWakes(db, { questId, ownerThreadId: worker }, offset, size) };
  }
  if (section === "notes") return { section, ...ledgerPage(noteTitles(db, questId, offset, size + 1).map(note => ({ ...note, id: note.key })), offset, size) };
  if (section === "plan") {
    const plan = readPlan(db, questId);
    const items = PLAN_SECTIONS.flatMap((key) => plan[key].map((item) => ({ section: key, ...item })));
    return { section, quest: readQuest(db, questId), changeCount: plan.changeCount,
      ...ledgerPage(items.slice(offset, offset + size + 1), offset, size) };
  }
  if (section === "history") return readHistoryPage(db, questId, offset, size);
  const sql = openOnly && section === "asks"
    ? `SELECT a.id, a.question, a.version ${openAsks} ORDER BY a.rowid DESC`
    : section === "held" && worker
      ? `SELECT id, kind, target, state, exact_act FROM held_acts WHERE quest_id = ?
        AND actor_thread_id = ? AND state IN ('waiting', 'escalated', 'approved') ORDER BY rowid DESC`
      : openOnly && section === "held"
        ? "SELECT id, kind, target, state FROM held_acts WHERE quest_id = ? AND state IN ('waiting', 'escalated') ORDER BY rowid DESC"
        : sections[section];
  const filter = section === "held" && worker ? [worker] : [];
  const rows = db.prepare<(string | number)[], Record<string, unknown>>(
    `${sql} LIMIT ? OFFSET ?`,
  ).all(questId, ...filter, size + 1, offset).map((row) => {
    if (row.questions === null) delete row.questions;
    for (const field of ["options", "questions", "answer", "evidence", "detail", "exact_act"]) {
      const value = row[field];
      if (typeof value === "string") row[field] = JSON.parse(value);
    }
    if (section === "workers") {
      const threadId = String(row.threadId);
      const report = db.prepare(`SELECT ${reportColumns}, v.result AS verdict FROM reports r
        LEFT JOIN verdicts v ON v.id = r.verdict_id WHERE r.thread_id = ? ORDER BY r.history_id DESC LIMIT 1`).get(threadId);
      const brief = workerBrief(db, threadId);
      row.brief = brief && withinBytes(brief, 280);
      row.latestReport = report;
      row.handoffs = workerHandoffs(db, questId, threadId).map(({ id }) => id);
    }
    if (section === "verdicts") {
      row.independence = independence(String(row.checkerFamily), String(row.makerFamily), row.makerConfirmed === 1);
      delete row.makerConfirmed;
    }
    return row;
  });
  return { section, ...ledgerPage(rows, offset, size) };
}

export function readWorkerLedger(db: Database, threadId: ThreadId, questId: QuestId, section: LedgerSection | "charter", offset: number) {
  if (section !== "plan" && section !== "asks" && section !== "held" && section !== "wakes" && section !== "charter" && section !== "notes") {
    throw new Error("Workers can read their brief, plan, member notes, open asks, held acts, their wakes, their work and the charter.");
  }
  const handoffs = section === "plan" && offset === 0 ? workerHandoffs(db, questId, threadId) : [];
  return { brief: workerBrief(db, threadId), ...(handoffs.length && { handoffs }),
    ...readLedger(db, questId, section, offset, LEDGER_PAGE_SIZE, true, threadId) };
}

export function readFirstLedgerMessage(
  db: Database, questId: QuestId, handoff?: Parameters<typeof firstLedgerMessage>[3], limits?: Parameters<typeof firstLedgerMessage>[4],
): string {
  const quest = readQuest(db, questId);
  if (!quest) throw new Error("Quest not found.");
  const titles = handoff ? noteTitles(db, questId, 0, LEDGER_PAGE_SIZE) : [];
  if (quest.kind === "home") {
    const open = listQuests(db).filter(({ kind, state }) => kind !== "home" && state === "open");
    return firstHomeMessage(quest, readPlan(db, questId).notes, open, limits,
      { count: countPendingRavens(db), items: pendingRavens(db, 0, LEDGER_PAGE_SIZE) }, handoff, titles);
  }
  const rows = (section: Exclude<LedgerSection, "plan" | "notes" | "wakes">, openOnly = false) =>
    readLedger(db, questId, section, 0, LEDGER_PAGE_SIZE, openOnly).items as Record<string, unknown>[];
  const pages = {
    "Open asks": rows("asks", true).map(({ question }) => String(question)),
    "Held acts": rows("held", true).map(({ target }) => String(target)),
    Workers: rows("workers").map(({ name, job, state }) => `${name} (${job}, ${state})`),
    Verdicts: rows("verdicts").map(({ result }) => String(result)),
    "Recent history": rows("history").map(({ kind }) => String(kind).replaceAll("-", " ")),
  };
  return firstLedgerMessage(quest, readPlan(db, questId), pages, handoff, limits, titles);
}

export function readStandingAsks(db: Database, questId: QuestId, includeAnswers: boolean) {
  const open = db.prepare<[QuestId, number], { id: string; version: number; question: string }>(`
    SELECT a.id, a.question, a.version ${openAsks} AND a.held_act_id IS NULL ORDER BY a.rowid DESC LIMIT ?
  `).all(questId, LEDGER_PAGE_SIZE);
  const answered = includeAnswers ? db.prepare<[QuestId], { id: string; question: string; text: string }>(`
    SELECT id, question, json_extract(answer, '$.text') AS text
    FROM asks WHERE quest_id = ? AND answer IS NOT NULL
    ORDER BY json_extract(answer, '$.at') DESC, rowid DESC LIMIT 3
  `).all(questId) : [];
  return { open, answered };
}

export function standingDetail(db: Database, questId: QuestId, now: number) {
  const oldest = db.prepare<[QuestId], number>(`SELECT MIN(a.created_at) ${openAsks}`).pluck().get(questId);
  const held = db.prepare<[QuestId], number>(`SELECT COUNT(*) FROM held_acts WHERE quest_id = ? AND state IN ('waiting', 'escalated')`).pluck().get(questId)!;
  const workers = db.prepare<[QuestId], { threadId: ThreadId; failed: number }>(`
    SELECT w.thread_id AS threadId, COALESCE(f.final, 0) AS failed FROM workers w
    LEFT JOIN worker_activity a ON a.thread_id = w.thread_id LEFT JOIN thread_failures f ON f.thread_id = w.thread_id
    WHERE w.quest_id = ? AND w.state <> 'released' AND (a.quiet_at IS NOT NULL OR f.final = 1)
  `).all(questId).map(({ threadId, failed }) => ({ threadId, state: failed ? "failed" : "quiet" }));
  const plan = readPlan(db, questId);
  const latest = db.prepare<[QuestId], string>(`SELECT detail FROM history WHERE quest_id = ? AND kind = 'quest-closed' ORDER BY id DESC LIMIT 1`).pluck().get(questId);
  const claims: { doneWhen?: { id: string; evidence: string }[] } | undefined = latest ? JSON.parse(latest).claims : undefined;
  return { oldestAskAgeMs: oldest == null ? null : Math.max(0, now - oldest), held, workers, doneWhen: {
    total: plan.doneWhen.length, reportedMet: claims?.doneWhen?.filter(({ evidence }) => evidence.trim().toLowerCase() !== "not met").length ?? 0,
  } };
}

export function observedCloseFacts(db: Database, questId: QuestId) {
  return {
    verdicts: db.prepare(`SELECT id, commit_sha AS "commit", tree_sha AS tree, result FROM verdicts WHERE quest_id = ? ORDER BY rowid`).all(questId),
    usedGrants: db.prepare(`SELECT id, kind, target FROM held_acts WHERE quest_id = ? AND state = 'used' ORDER BY rowid`).all(questId),
  };
}

export function oldestOpenAsk(db: Database, questId: QuestId) {
  return db.prepare<[QuestId], { count: number; oldestAt: number | null }>(
    `SELECT COUNT(*) AS count, MIN(a.created_at) AS oldestAt ${openAsks}`,
  ).get(questId)!;
}

export function countOpenAsks(db: Database, questId: QuestId): number {
  return oldestOpenAsk(db, questId).count;
}
