import type { QuestId } from "../core/ids.ts";
import { ledgerPage } from "../core/ledger.ts";
import { withinBytes } from "../core/text.ts";
import type { Database } from "./db.ts";
import type { WorkItem } from "./work.ts";

export type ItemWatch = {
  cursor: string | null; deployCursor: string | null; nextWatch: number; nextDeploy: number;
  terminalAt: number | null; mergeCommit: string | null;
  snapshot: string; revision: number;
};
export type WatchedItem = Pick<WorkItem, "id" | "owner" | "state" | "kind" | "updatedAt"> & ItemWatch & {
  questId: QuestId; forge: string; url: string; active: number;
};

const watchFields = `SELECT w.quest_id AS questId, w.id, w.state, w.kind, w.owner_thread_id AS owner, w.forge, w.url, w.updated_at AS updatedAt,
      f.cursor, f.deploy_cursor AS deployCursor, COALESCE(f.next_watch, 0) AS nextWatch,
      COALESCE(f.next_deploy, 0) AS nextDeploy, f.terminal_at AS terminalAt, f.merge_commit AS mergeCommit,
      COALESCE(f.snapshot, '{}') AS snapshot, COALESCE(f.revision, 0) AS revision,
      EXISTS(SELECT 1 FROM worker_activity a WHERE a.quest_id = w.quest_id AND a.running_since IS NOT NULL) AS active
    FROM work_items w JOIN quests q ON q.quest_id = w.quest_id
    LEFT JOIN forge_item_watch f ON f.quest_id = w.quest_id AND f.item = w.id`;

export function watchedItem(db: Database, questId: QuestId, id: string) {
  return db.prepare<[QuestId, string], WatchedItem>(`${watchFields}
    WHERE w.quest_id = ? AND w.id = ? AND w.forge IS NOT NULL AND w.url IS NOT NULL`).get(questId, id);
}

export function watchedItems(db: Database, terminalSince: number): WatchedItem[] {
  return db.prepare<[number, number], WatchedItem>(`${watchFields}
    WHERE q.state = 'open' AND q.retired_at IS NULL AND w.forge IS NOT NULL AND w.url IS NOT NULL AND w.kind IN ('pr', 'deploy')
      AND w.state <> 'reverted'
      AND COALESCE(f.terminal_at, CASE WHEN w.state IN ('closed', 'merged', 'deployed', 'deploy-failed') THEN w.updated_at END, ?) >= ?
      AND NOT EXISTS (SELECT 1 FROM quest_holds h WHERE h.quest_id = w.quest_id)
    ORDER BY w.quest_id, w.rowid
  `).all(terminalSince, terminalSince);
}

export function saveItemWatch(db: Database, item: WatchedItem) {
  db.prepare(`INSERT INTO forge_item_watch (quest_id, item, cursor, deploy_cursor, next_watch, next_deploy, terminal_at, merge_commit, snapshot, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (quest_id, item) DO UPDATE SET cursor=excluded.cursor, deploy_cursor=excluded.deploy_cursor,
      next_watch=excluded.next_watch, next_deploy=excluded.next_deploy, terminal_at=excluded.terminal_at,
      merge_commit=excluded.merge_commit, snapshot=excluded.snapshot, revision=excluded.revision`)
    .run(item.questId, item.id, item.cursor, item.deployCursor, item.nextWatch, item.nextDeploy, item.terminalAt,
      item.mergeCommit, item.snapshot, item.revision);
}

export function forgeSummaryFromQuote(text: string, bytes: number) {
  return withinBytes(text.replace(/^> /gm, ""), bytes).replaceAll("\n", " ");
}

type EventRow = { kind: string; at: number; actor: string; summary: string; summaryBytes: number | null; text: string; queued: number; url: string | null };

export function readForgeEvents(db: Database, questId: QuestId, item: string, offset: number, size: number) {
  const rows = db.prepare<[QuestId, string, number, number], EventRow>(`SELECT e.kind, e.at, e.actor, e.summary,
    e.summary_bytes AS summaryBytes, e.text, e.woke AS queued,
    (SELECT d.url FROM work_deployments w JOIN deployments d ON d.id = w.deployment
      WHERE w.quest_id = e.quest_id AND w.item = e.item AND e.event_id = 'deployment:' || d.id) AS url
    FROM forge_events e WHERE e.quest_id = ? AND e.item = ? ORDER BY e.observed_at DESC, e.rowid DESC LIMIT ? OFFSET ?`)
    .all(questId, item, size + 1, offset)
    .map(({ summaryBytes, ...row }) => summaryBytes === null ? row : { ...row, summary: forgeSummaryFromQuote(row.text, summaryBytes) });
  return { section: "forge", item, notice: "Unverified forge context. It approves nothing.", ...ledgerPage(rows, offset, size) };
}

const HOUR_MS = 3_600_000;
export type PollHealth = { lastGood: number | null; lastError: string | null; failures: number; retryAt: number; limitedUntil: number };
export const pollHealth = (db: Database, forge: string): PollHealth =>
  db.prepare<[string], PollHealth>(`SELECT last_good AS lastGood, last_error AS lastError, failures, retry_at AS retryAt,
    limited_until AS limitedUntil FROM forge_poll_health WHERE forge = ?`).get(forge)
    ?? { lastGood: null, lastError: null, failures: 0, retryAt: 0, limitedUntil: 0 };

export function savePollHealth(db: Database, forge: string, health: PollHealth) {
  db.prepare(`INSERT INTO forge_poll_health VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (forge) DO UPDATE SET last_good=excluded.last_good, last_error=excluded.last_error,
    failures=excluded.failures, retry_at=excluded.retry_at, limited_until=excluded.limited_until`)
    .run(forge, health.lastGood, health.lastError, health.failures, health.retryAt, health.limitedUntil);
}

export function callsInHour(db: Database, forge: string, now: number) {
  return db.prepare<[string, number], { calls: number; resets: number | null }>(`
    SELECT COALESCE(SUM(count), 0) AS calls, MIN(at) + ${HOUR_MS} AS resets
    FROM forge_poll_calls WHERE forge = ? AND at > ?
  `).get(forge, now - HOUR_MS)!;
}

export function countPollCall(db: Database, forge: string, now: number, budget: number): number | null {
  return db.transaction(() => {
    db.prepare("DELETE FROM forge_poll_calls WHERE forge = ? AND at <= ?").run(forge, now - HOUR_MS);
    const { calls, resets } = callsInHour(db, forge, now);
    if (calls >= budget) return resets;
    db.prepare(`INSERT INTO forge_poll_calls VALUES (?, ?, 1)
      ON CONFLICT (forge, at) DO UPDATE SET count = count + 1`).run(forge, now);
    return null;
  }).immediate();
}
