import type { QuestId, ThreadId } from "../core/ids.ts";
import type { KeeperNameUse } from "../core/names.ts";
import { advanceSlot, type KeeperSlot } from "../core/slot.ts";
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
    SELECT s.quest_id AS questId, s.name, s.revision, h.thread_id AS threadId
    FROM slots s JOIN slot_holders h USING (quest_id, revision)
    WHERE s.quest_id = ?
  `).get(questId);
}

export function keeperNameUses(db: Database): KeeperNameUse[] {
  // A closed quest can reopen and an open quest can replace its Keeper, preserving the name.
  return db.prepare<[], KeeperNameUse>(`
    SELECT s.name, s.quest_id AS questId,
      CASE WHEN q.state = 'closed' AND h.deleted_at IS NOT NULL THEN MAX(h.deleted_at, COALESCE((
        SELECT at FROM history WHERE quest_id = s.quest_id AND kind = 'quest-closed' ORDER BY id DESC LIMIT 1
      ), h.deleted_at)) END AS retiredAt
    FROM slots s JOIN quests q USING (quest_id) JOIN slot_holders h USING (quest_id, revision)
  `).all();
}

export function recordKeeperDeletion(db: Database, threadId: ThreadId, at: number): void {
  db.prepare("UPDATE slot_holders SET deleted_at = ? WHERE thread_id = ? AND deleted_at IS NULL").run(at, threadId);
}

function insertHolder(db: Database, slot: KeeperSlot, at: number): void {
  const inserted = db.prepare(`
    INSERT INTO slot_holders (quest_id, revision, thread_id, started_at)
    SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM workers WHERE thread_id = ?)
  `).run(slot.questId, slot.revision, slot.threadId, at, slot.threadId);
  if (inserted.changes !== 1) throw new Error("A worker thread cannot hold a Keeper slot");
}

export function createSlot(db: Database, keeper: Omit<KeeperSlot, "revision">, at: number): void {
  const slot: KeeperSlot = { ...keeper, revision: 1 };
  db.transaction(() => {
    db.prepare("INSERT INTO slots (quest_id, name, revision) VALUES (?, ?, ?)")
      .run(slot.questId, slot.name, slot.revision);
    insertHolder(db, slot, at);
  })();
}

export function replaceKeeper(
  db: Database, questId: QuestId, expectedRevision: number, newThreadId: ThreadId, reason: string, at: number,
  queueHandoff = false,
): ReturnType<typeof advanceSlot> {
  return db.transaction(() => {
    const current = readSlot(db, questId);
    if (!current) throw new Error("Keeper slot not found");
    const replacement = advanceSlot(current, expectedRevision, newThreadId);
    const { slot } = replacement;
    db.prepare("UPDATE slot_holders SET ended_at = ?, reason = ? WHERE quest_id = ? AND revision = ?")
      .run(at, reason, questId, current.revision);
    db.prepare("UPDATE slots SET revision = ?, replace_requested = 0 WHERE quest_id = ?").run(slot.revision, questId);
    insertHolder(db, slot, at);
    appendHistory(db, {
      questId, at, kind: "keeper-replaced",
      detail: { oldThreadId: current.threadId, newThreadId, reason, revision: slot.revision },
    });
    db.prepare(`
      UPDATE outbox SET target_thread_id = NULL WHERE target_thread_id = ? AND quest_id = ? AND state = 'pending'
    `).run(current.threadId, questId);
    if (queueHandoff) db.prepare("INSERT INTO keeper_handoffs (thread_id, quest_id, previous_thread_id) VALUES (?, ?, ?)")
      .run(newThreadId, questId, current.threadId);
    voidKeeperGrants(db, current.threadId, at);
    return replacement;
  }).immediate();
}
