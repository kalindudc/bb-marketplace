import type { QuestId, ThreadId } from "../core/ids.ts";
import { pickKeeperName, type KeeperNameUse, type NamePool } from "../core/names.ts";
import { advanceSlot, keeperTakeoverLine, type KeeperSlot } from "../core/slot.ts";
import type { Database } from "./db.ts";
import { appendHistory } from "./history.ts";
import { voidKeeperGrants } from "./grants.ts";

export type KeeperHandoff = { threadId: ThreadId; questId: QuestId; previousThreadId: ThreadId; prepared: number };
const handoffFields = "thread_id AS threadId, quest_id AS questId, previous_thread_id AS previousThreadId, prepared";

export function readKeeperHandoff(db: Database, threadId: ThreadId): KeeperHandoff | undefined {
  return db.prepare<[ThreadId], KeeperHandoff>(`SELECT ${handoffFields} FROM keeper_handoffs WHERE thread_id = ?`).get(threadId);
}

export function listKeeperHandoffs(db: Database): KeeperHandoff[] {
  return db.prepare<[], KeeperHandoff>(`SELECT ${handoffFields} FROM keeper_handoffs ORDER BY rowid`).all();
}

export function readSlot(db: Database, questId: QuestId): KeeperSlot | undefined {
  return db.prepare<[QuestId], KeeperSlot>(`
    SELECT s.quest_id AS questId, h.name, s.revision, h.thread_id AS threadId
    FROM slots s JOIN slot_holders h USING (quest_id, revision)
    WHERE s.quest_id = ?
  `).get(questId);
}

export function readKeeperTakeover(db: Database, threadId: ThreadId, former: boolean) {
  const oldOrNew = former ? "previous" : "holder";
  const row = db.prepare<[ThreadId], { name: string; previousName: string; reason: string; at: number }>(`
    SELECT holder.name, previous.name AS previousName, previous.reason, previous.ended_at AS at
    FROM slot_holders holder JOIN slot_holders previous
      ON previous.quest_id = holder.quest_id AND previous.revision + 1 = holder.revision
    WHERE ${oldOrNew}.thread_id = ? AND holder.name <> previous.name
  `).get(threadId);
  return row ? { line: keeperTakeoverLine(row.name, row.previousName), reason: row.reason, at: row.at } : null;
}

// The first prompt needs the name before spawn returns a thread to bind.
const reservedNames = new WeakMap<Database, Set<KeeperNameUse>>();

export function keeperNameUses(db: Database): KeeperNameUse[] {
  const rows = db.prepare<[], KeeperNameUse>(`
    SELECT h.name, h.quest_id AS questId,
      CASE WHEN h.ended_at IS NOT NULL THEN h.ended_at
        WHEN q.state = 'closed' AND h.deleted_at IS NOT NULL THEN MAX(h.deleted_at, COALESCE((
          SELECT at FROM history WHERE quest_id = h.quest_id AND kind = 'quest-closed' ORDER BY id DESC LIMIT 1
        ), h.deleted_at)) END AS retiredAt
    FROM slot_holders h JOIN quests q USING (quest_id)
  `).all();
  return rows.concat([...(reservedNames.get(db) ?? [])]);
}

function nextKeeperName(db: Database, previous: KeeperSlot, pool?: NamePool): string {
  return pickKeeperName(keeperNameUses(db), previous.questId, pool, Math.random, previous.name);
}

export function reserveKeeperName(db: Database, pool: NamePool, previous?: KeeperSlot) {
  const use = { name: previous ? nextKeeperName(db, previous, pool) : pickKeeperName(keeperNameUses(db), null, pool),
    questId: previous?.questId ?? "", retiredAt: null };
  let pending = reservedNames.get(db);
  if (!pending) reservedNames.set(db, pending = new Set());
  pending.add(use);
  const release = () => pending.delete(use);
  return { name: use.name, release };
}

export function recordKeeperDeletion(db: Database, threadId: ThreadId, at: number): void {
  db.prepare("UPDATE slot_holders SET deleted_at = ? WHERE thread_id = ? AND deleted_at IS NULL").run(at, threadId);
}

function insertHolder(db: Database, slot: KeeperSlot, at: number): void {
  const inserted = db.prepare(`
    INSERT INTO slot_holders (quest_id, revision, thread_id, name, started_at)
    SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM workers WHERE thread_id = ?)
  `).run(slot.questId, slot.revision, slot.threadId, slot.name, at, slot.threadId);
  if (inserted.changes !== 1) throw new Error("A worker thread cannot hold a Keeper slot");
}

export function createSlot(db: Database, keeper: Omit<KeeperSlot, "revision">, at: number): void {
  const slot: KeeperSlot = { ...keeper, revision: 1 };
  db.transaction(() => {
    db.prepare("INSERT INTO slots (quest_id, revision) VALUES (?, ?)").run(slot.questId, slot.revision);
    insertHolder(db, slot, at);
  })();
}

export function replaceKeeper(
  db: Database, questId: QuestId, expectedRevision: number, newThreadId: ThreadId, reason: string, at: number,
  handoff?: { name: string; projectId?: string },
): ReturnType<typeof advanceSlot> {
  return db.transaction(() => {
    const current = readSlot(db, questId);
    if (!current) throw new Error("Keeper slot not found");
    const replacement = advanceSlot(current, expectedRevision, newThreadId, handoff?.name ?? nextKeeperName(db, current));
    const { slot } = replacement;
    db.prepare("UPDATE slot_holders SET ended_at = ?, reason = ? WHERE quest_id = ? AND revision = ?")
      .run(at, reason, questId, current.revision);
    db.prepare("UPDATE slots SET revision = ?, replace_requested = 0 WHERE quest_id = ?").run(slot.revision, questId);
    insertHolder(db, slot, at);
    if (handoff?.projectId) db.prepare("UPDATE quests SET project_id = ? WHERE quest_id = ?").run(handoff.projectId, questId);
    appendHistory(db, {
      questId, at, kind: "keeper-replaced",
      detail: { oldThreadId: current.threadId, newThreadId, oldName: current.name, newName: slot.name,
        line: keeperTakeoverLine(slot.name, current.name), reason, revision: slot.revision },
    });
    db.prepare(`
      UPDATE outbox SET target_thread_id = NULL, state = 'pending',
        not_before = CASE WHEN state = 'held' THEN ? ELSE not_before END,
        attempts = CASE WHEN state = 'held' THEN 0 ELSE attempts END,
        fold_until = CASE WHEN state = 'held' THEN NULL ELSE fold_until END
      WHERE quest_id = ? AND (state = 'held' OR (state = 'pending' AND target_thread_id = ?))
    `).run(at, questId, current.threadId);
    if (handoff) db.prepare("INSERT INTO keeper_handoffs (thread_id, quest_id, previous_thread_id) VALUES (?, ?, ?)")
      .run(newThreadId, questId, current.threadId);
    voidKeeperGrants(db, current.threadId, at);
    return replacement;
  }).immediate();
}
