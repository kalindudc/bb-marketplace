import type { QuestId, ThreadId } from "../core/ids.ts";
import type { WorkerChain, WorkerRecord, WorkerReport } from "../core/worker-record.ts";
import type { Database } from "./db.ts";
import { reportColumns, workerHandoffs } from "./reports.ts";
import { presentStatus } from "./status.ts";

export function partyWorkerRecord(db: Database, questId: QuestId, threadId: ThreadId, full = false) {
  const rows = db.prepare<[ThreadId], WorkerReport>(`SELECT ${reportColumns}, v.result AS verdict, w.name AS author
    FROM reports r LEFT JOIN verdicts v ON v.id = r.verdict_id LEFT JOIN workers w ON w.thread_id = r.thread_id
    WHERE r.thread_id = ? ORDER BY r.history_id DESC${full ? "" : " LIMIT 1"}`).all(threadId);
  const handoffs = workerHandoffs(db, questId, threadId).map(row => {
    const author = db.prepare<[ThreadId, ThreadId], string>(`SELECT name FROM workers WHERE thread_id = ?
      UNION ALL SELECT name FROM slot_holders WHERE thread_id = ? LIMIT 1`).pluck().get(row.threadId, row.threadId) ?? null;
    const verdict = row.verdictId ? db.prepare<[string], WorkerReport["verdict"]>("SELECT result FROM verdicts WHERE id = ?").pluck().get(row.verdictId) : null;
    return { ...row, author, verdict: verdict ?? null };
  });
  return { handoffs, reports: rows };
}

type Event = { id: number; at: number; kind: string; detail: string };
function workerEvents(db: Database, questId: QuestId, threadId: ThreadId) {
  return db.prepare<[QuestId, ThreadId], Event>(`SELECT id, at, kind, detail FROM history WHERE quest_id = ?
    AND kind IN ('worker-told', 'worker-commit', 'status') AND json_extract(detail, '$.threadId') = ? ORDER BY at, id`).all(questId, threadId);
}

export function ownWorkerRecord(db: Database, threadId: ThreadId): WorkerRecord | null {
  const worker = db.prepare<[number, ThreadId], Pick<WorkerRecord, "job" | "name" | "model" | "state" | "brief" | "hiredAt" | "hiredBy" |
    "keepReason" | "endedReason" | "releaseNote" | "costAtEnd"> & { questId: QuestId }>(`SELECT w.quest_id AS questId,
    w.job, w.name, w.model, w.state, a.brief, w.hired_at AS hiredAt, keeper.name AS hiredBy,
    CASE WHEN w.keep_until > ? THEN w.keep_reason END AS keepReason,
    w.ended_reason AS endedReason, w.release_note AS releaseNote, w.cost_at_end AS costAtEnd
    FROM workers w LEFT JOIN worker_activity a ON a.thread_id = w.thread_id LEFT JOIN slot_holders keeper ON keeper.thread_id = w.hired_by
    WHERE w.thread_id = ?`).get(Date.now(), threadId);
  if (!worker) return null;
  const { questId, ...record } = worker;
  const { handoffs, reports } = partyWorkerRecord(db, questId, threadId, true);
  const messages: WorkerRecord["messages"] = [], commits: WorkerRecord["commits"] = [], updates: WorkerRecord["updates"] = [];
  for (const { id, at, kind, detail } of workerEvents(db, questId, threadId)) {
    const data = JSON.parse(detail);
    if (kind === "status") updates.push(presentStatus({ id, at }, data));
    else if (kind === "worker-commit") commits.push({ id, at, sha: data.sha });
    else {
      const author = db.prepare<[ThreadId], string>("SELECT name FROM slot_holders WHERE thread_id = ?").pluck().get(data.by) ?? null;
      messages.push({ id, at, text: data.text, recheck: data.recheck === true, author });
    }
  }
  const checks = db.prepare<[QuestId, ThreadId], WorkerRecord["checks"][number]>(`SELECT v.id, COALESCE(v.at, r.at) AS at, v.commit_sha AS "commit",
    v.result, w.title AS work, prev.commit_sha AS supersededCommit FROM verdicts v LEFT JOIN verdicts prev ON prev.id = v.supersedes
    LEFT JOIN reports r ON r.verdict_id = v.id
    LEFT JOIN work_items w ON w.quest_id = v.quest_id AND w.id = v.work_item
    WHERE v.quest_id = ? AND v.checker_thread_id = ? ORDER BY v.rowid`).all(questId, threadId);
  return { ...record, handoffs, reports, messages, commits, updates, checks };
}

export function workerChains(db: Database, questId: QuestId) {
  type Check = { id: string; supersedes: string | null; threadId: ThreadId; commit: string; result: "verified" | "rejected"; at: number | null };
  const checks = db.prepare<[QuestId], Check>(`SELECT id, supersedes, checker_thread_id AS threadId, commit_sha AS "commit", result, at
    FROM verdicts WHERE quest_id = ? ORDER BY rowid`).all(questId);
  const checkById = new Map(checks.map(check => [check.id, check]));
  const next = new Map(checks.flatMap(check => check.supersedes && checkById.has(check.supersedes) ? [[check.supersedes, check] as const] : []));
  const requests = new Map<string, { at: number; text: string }[]>();
  for (const row of db.prepare<[QuestId], { at: number; verdict: string; text: string }>(`SELECT at,
    json_extract(detail, '$.verdict') AS verdict, json_extract(detail, '$.text') AS text FROM history
    WHERE quest_id = ? AND kind = 'worker-told' AND json_type(detail, '$.verdict') = 'text' ORDER BY at, id`).all(questId)) {
    const list = requests.get(row.verdict) ?? [];
    list.push(row);
    requests.set(row.verdict, list);
  }
  const byWorker = new Map<ThreadId, WorkerChain[]>();
  for (const root of checks.filter(check => !check.supersedes || !checkById.has(check.supersedes))) {
    const chain: WorkerChain = [];
    const members = new Set<ThreadId>();
    for (let check: Check | undefined = root; check; ) {
      members.add(check.threadId);
      const after: Check | undefined = next.get(check.id);
      const tells = requests.get(check.id)?.filter(row => !after?.at || row.at <= after.at).map(row => row.text) ?? [];
      if (after || tells.length) chain.push({ id: check.id, before: check.commit, after: after?.commit ?? null,
        first: check.result, last: after?.result ?? null, requests: tells });
      check = after;
    }
    if (chain.length) for (const member of members) {
      const existing = byWorker.get(member) ?? [];
      existing.push(chain);
      byWorker.set(member, existing);
    }
  }
  return byWorker;
}
