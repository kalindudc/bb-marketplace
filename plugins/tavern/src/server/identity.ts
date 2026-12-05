import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { WorkerJob } from "../core/jobs.ts";
import type { QuestKind } from "../core/quest.ts";
import type { Database } from "../store/db.ts";
import { readSlot } from "../store/slots.ts";
import { isSetupThread } from "../store/setup.ts";

type QuestScope = { questId: QuestId; questKind: QuestKind };
type KeeperIdentity = QuestScope & { job: "keeper"; revision: number; name: string; state: "current" | "fenced" };
type WorkerIdentity = QuestScope & { job: WorkerJob; state?: "fenced" };
type DescendantIdentity = QuestScope & { job: "descendant"; rootThreadId: ThreadId; state: "current" | "fenced" };
export type ThreadIdentity = KeeperIdentity | WorkerIdentity | DescendantIdentity;

function prepareIdentity(db: Database) {
  const holder = db.prepare<[ThreadId], KeeperIdentity>(`
    SELECT h.quest_id AS questId, q.kind AS questKind, 'keeper' AS job, h.revision, h.name,
      CASE WHEN q.retired_at IS NULL AND h.revision = s.revision AND h.ended_at IS NULL THEN 'current' ELSE 'fenced' END AS state
    FROM slot_holders h JOIN slots s USING (quest_id) JOIN quests q USING (quest_id)
    WHERE h.thread_id = ?
  `);
  const worker = db.prepare<[ThreadId], WorkerIdentity & { lifecycle: string }>(`
    SELECT w.quest_id AS questId, q.kind AS questKind, w.job, w.state AS lifecycle
    FROM workers w JOIN quests q USING (quest_id)
    WHERE w.thread_id = ?
  `);
  const descendant = db.prepare<[ThreadId], DescendantIdentity>(`
    SELECT d.quest_id AS questId, q.kind AS questKind, 'descendant' AS job, d.root_thread_id AS rootThreadId,
      CASE WHEN q.retired_at IS NOT NULL OR h.ended_at IS NOT NULL OR w.state = 'released' THEN 'fenced' ELSE 'current' END AS state
    FROM guard_descendants d JOIN quests q USING (quest_id)
    LEFT JOIN slot_holders h ON h.thread_id = d.root_thread_id
    LEFT JOIN workers w ON w.thread_id = d.root_thread_id
    WHERE d.thread_id = ?
  `);
  return (threadId: ThreadId): ThreadIdentity | undefined => {
    const keeper = holder.get(threadId);
    if (keeper) return keeper;
    const member = worker.get(threadId);
    if (!member) return descendant.get(threadId);
    const { lifecycle, ...owner } = member;
    return lifecycle === "released" ? { ...owner, state: "fenced" } : owner;
  };
}

export function resolveSetupIdentity(db: Database, threadId: ThreadId): { job: "setup" } | undefined {
  if (isSetupThread(db, threadId)) return { job: "setup" };
}

const identityQueries = new WeakMap<Database, ReturnType<typeof prepareIdentity>>();
export function resolveThreadIdentity(db: Database, threadId: ThreadId): ThreadIdentity | undefined {
  let lookup = identityQueries.get(db);
  if (!lookup) {
    lookup = prepareIdentity(db);
    identityQueries.set(db, lookup);
  }
  return lookup(threadId);
}

export function refuseFencedKeeper(db: Database, threadId: ThreadId): void {
  const owner = resolveThreadIdentity(db, threadId);
  if (owner?.job === "keeper" && owner.state === "fenced") {
    if (db.prepare("SELECT retired_at FROM quests WHERE quest_id = ? AND retired_at IS NOT NULL").get(owner.questId)) {
      throw new Error("This outpost has been retired.");
    }
    throw new Error(`You no longer hold this quest. The current Keeper is ${readSlot(db, owner.questId)!.threadId}.`);
  }
}

type ParentLink = { id: ThreadId; parentThreadId?: ThreadId | null };

export function createThreadAncestry(bb: BbPluginApi, db: Database) {
  const paths = new Map<ThreadId, ThreadId[]>();
  let generation = 0;
  const save = db.prepare(`
    INSERT INTO guard_descendants (thread_id, quest_id, root_thread_id) VALUES (?, ?, ?)
    ON CONFLICT (thread_id) DO NOTHING
  `);
  const setupRoot = db.prepare<[ThreadId], ThreadId>(
    "SELECT COALESCE(root_thread_id, thread_id) FROM setup_threads WHERE thread_id = ?",
  ).pluck();
  const saveSetup = db.prepare("INSERT OR IGNORE INTO setup_threads (thread_id, started_at, root_thread_id) VALUES (?, ?, ?)");
  const rememberSetup = db.transaction((path: ThreadId[], index: number, root: ThreadId) => {
    for (let i = 0; i < index; i++) saveSetup.run(path[i], Date.now(), root);
  });
  const remember = db.transaction((path: ThreadId[], index: number, owner: ThreadIdentity) => {
    const root = owner.job === "descendant" ? owner.rootThreadId : path[index];
    for (let i = 0; i < index; i++) save.run(path[i], owner.questId, root);
  });

  async function resolve(threadId: ThreadId, known?: ParentLink): Promise<ThreadIdentity | undefined> {
    const identity = resolveThreadIdentity(db, threadId);
    // Persisted descendants keep their existing quest guard even when moved.
    if (identity || isSetupThread(db, threadId)) return identity;
    let path = paths.get(threadId);
    if (!path) {
      const version = generation;
      const visited = new Set<ThreadId>([threadId]);
      let link = known ?? await bb.sdk.threads.get({ threadId });
      while (link.parentThreadId && !visited.has(link.parentThreadId)) {
        const id = link.parentThreadId;
        const suffix = paths.get(id);
        if (suffix) {
          for (const ancestor of suffix) visited.add(ancestor);
          break;
        }
        visited.add(id);
        if (resolveThreadIdentity(db, id) || isSetupThread(db, id)) break;
        link = await bb.sdk.threads.get({ threadId: id });
      }
      if (version !== generation) return resolve(threadId);
      path = [...visited];
      for (const [i, id] of path.entries()) if (!paths.has(id)) paths.set(id, path.slice(i));
    }
    // An ordinary parent can become a Keeper without being reparented.
    for (const [i, id] of path.entries()) {
      const owner = resolveThreadIdentity(db, id);
      const root = setupRoot.get(id);
      if (root) { rememberSetup(path, i, root); return; }
      if (!owner) continue;
      if (i === 0) return owner;
      remember(path, i, owner);
      return resolveThreadIdentity(db, threadId);
    }
  }

  function invalidate(threadId: ThreadId) {
    generation++;
    if (!paths.delete(threadId)) return;
    for (const [id, path] of paths) if (path.includes(threadId)) paths.delete(id);
  }

  return { resolve, invalidate };
}
