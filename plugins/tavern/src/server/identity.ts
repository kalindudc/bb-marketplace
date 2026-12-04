import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { WorkerJob } from "../core/jobs.ts";
import type { QuestKind } from "../core/quest.ts";
import type { Database } from "../store/db.ts";
import { readSlot } from "../store/slots.ts";

type QuestScope = { questId: QuestId; questKind: QuestKind };
type KeeperIdentity = QuestScope & { job: "keeper"; revision: number; state: "current" | "fenced" };
type WorkerIdentity = QuestScope & { job: WorkerJob; state?: "fenced" };
type DescendantIdentity = QuestScope & { job: "descendant"; rootThreadId: ThreadId; state: "current" | "fenced" };
export type ThreadIdentity = KeeperIdentity | WorkerIdentity | DescendantIdentity;

export function resolveThreadIdentity(db: Database, threadId: ThreadId): ThreadIdentity | undefined {
  const holder = db.prepare<[ThreadId], KeeperIdentity>(`
    SELECT h.quest_id AS questId, q.kind AS questKind, 'keeper' AS job, h.revision,
      CASE WHEN h.revision = s.revision AND h.ended_at IS NULL THEN 'current' ELSE 'fenced' END AS state
    FROM slot_holders h JOIN slots s USING (quest_id) JOIN quests q USING (quest_id)
    WHERE h.thread_id = ?
  `).get(threadId);
  if (holder) return holder;

  const worker = db.prepare<[ThreadId], WorkerIdentity & { lifecycle: string }>(`
    SELECT w.quest_id AS questId, q.kind AS questKind, w.job, w.state AS lifecycle
    FROM workers w JOIN quests q USING (quest_id)
    WHERE w.thread_id = ?
  `).get(threadId);
  if (worker) {
    const { lifecycle, ...owner } = worker;
    return lifecycle === "released" ? { ...owner, state: "fenced" } : owner;
  }

  return db.prepare<[ThreadId], DescendantIdentity>(`
    SELECT d.quest_id AS questId, q.kind AS questKind, 'descendant' AS job, d.root_thread_id AS rootThreadId,
      CASE WHEN h.ended_at IS NOT NULL OR w.state = 'released' THEN 'fenced' ELSE 'current' END AS state
    FROM guard_descendants d JOIN quests q USING (quest_id)
    LEFT JOIN slot_holders h ON h.thread_id = d.root_thread_id
    LEFT JOIN workers w ON w.thread_id = d.root_thread_id
    WHERE d.thread_id = ?
  `).get(threadId);
}

export function refuseFencedKeeper(db: Database, threadId: ThreadId): void {
  const owner = resolveThreadIdentity(db, threadId);
  if (owner?.job === "keeper" && owner.state === "fenced") {
    throw new Error(`You no longer hold this quest. The current Keeper is ${readSlot(db, owner.questId)!.threadId}.`);
  }
}

type ParentLink = { id: ThreadId; parentThreadId?: ThreadId | null };

export async function followThreadAncestry(bb: BbPluginApi, db: Database, thread: ParentLink): Promise<ThreadIdentity | undefined> {
  const unseen = new Set<ThreadId>();
  let link = thread;
  for (;;) {
    const owner = resolveThreadIdentity(db, link.id);
    if (owner) {
      if (!unseen.size) return owner;
      const save = db.prepare(`
        INSERT INTO guard_descendants (thread_id, quest_id, root_thread_id) VALUES (?, ?, ?)
        ON CONFLICT (thread_id) DO NOTHING
      `);
      const root = owner.job === "descendant" ? owner.rootThreadId : link.id;
      db.transaction(() => {
        for (const id of unseen) save.run(id, owner.questId, root);
      })();
      return resolveThreadIdentity(db, thread.id);
    }
    unseen.add(link.id);
    if (!link.parentThreadId || unseen.has(link.parentThreadId)) return;
    const knownParent = resolveThreadIdentity(db, link.parentThreadId);
    link = knownParent ? { id: link.parentThreadId } : await bb.sdk.threads.get({ threadId: link.parentThreadId });
  }
}
