import type { QuestId, ThreadId } from "../core/ids.ts";
import type { QuestKind } from "../core/quest.ts";
import type { Database } from "../store/db.ts";

type WorkerJob = "ranger" | "smith" | "warden" | "wanderer";
type QuestScope = { questId: QuestId; questKind: QuestKind };
type KeeperIdentity = QuestScope & { job: "keeper"; revision: number; state: "current" | "fenced" };
type WorkerIdentity = QuestScope & { job: WorkerJob };
export type ThreadIdentity = KeeperIdentity | WorkerIdentity;

export function resolveThreadIdentity(db: Database, threadId: ThreadId): ThreadIdentity | undefined {
  const holder = db.prepare<[ThreadId], KeeperIdentity>(`
    SELECT h.quest_id AS questId, q.kind AS questKind, 'keeper' AS job, h.revision,
      CASE WHEN h.revision = s.revision AND h.ended_at IS NULL THEN 'current' ELSE 'fenced' END AS state
    FROM slot_holders h JOIN slots s USING (quest_id) JOIN quests q USING (quest_id)
    WHERE h.thread_id = ?
  `).get(threadId);
  if (holder) return holder;

  return db.prepare<[ThreadId], WorkerIdentity>(`
    SELECT w.quest_id AS questId, q.kind AS questKind, w.job
    FROM workers w JOIN quests q USING (quest_id)
    WHERE w.thread_id = ?
  `).get(threadId);
}
