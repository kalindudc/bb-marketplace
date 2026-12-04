import { changeJournal, type JournalAdd, type JournalChange, type JournalEntry, JournalRefusal } from "../core/journal.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "./db.ts";

type Before = { id: string; entry: JournalEntry | null; index: number };
type Undo = Before[];
type Row = { entries: string; undo: string; next_id: number };
type Owner = { owner: ThreadId; idle_since: number | null };

function beforeChange(before: JournalEntry[], after: JournalEntry[]): Undo {
  const byId = new Map(before.map((entry, index) => [entry.id, { entry, index }]));
  const touched: Undo = [];
  for (const entry of after) {
    const old = byId.get(entry.id);
    if (entry !== old?.entry) touched.push({ id: entry.id, entry: old?.entry ?? null, index: old?.index ?? -1 });
    byId.delete(entry.id);
  }
  for (const [id, old] of byId) touched.push({ id, ...old });
  return touched;
}

function restore(entries: JournalEntry[], patch: Undo): JournalEntry[] {
  const touched = new Set(patch.map(({ id }) => id));
  const restored = entries.filter(({ id }) => !touched.has(id));
  for (const { entry, index } of patch.sort((a, b) => a.index - b.index)) {
    if (entry) restored.splice(index, 0, entry);
  }
  return restored;
}

export function createJournalStore(db: Database, changed: (threadId: ThreadId) => void, now = Date.now) {
  const row = db.prepare<[ThreadId], Row>("SELECT entries, undo, next_id FROM journal WHERE thread_id = ?");
  const currentEntries = db.prepare<[ThreadId], Pick<Row, "entries">>("SELECT entries FROM journal WHERE thread_id = ?");
  const save = db.prepare(`
    INSERT INTO journal (thread_id, quest_id, entries, undo, next_id) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (thread_id) DO UPDATE SET quest_id = coalesce(excluded.quest_id, journal.quest_id),
      entries = excluded.entries, undo = excluded.undo, next_id = excluded.next_id
  `);
  const owners = db.prepare<[ThreadId], Owner>("SELECT owner, idle_since FROM journal_owners WHERE thread_id = ?");
  const addOwner = db.prepare("INSERT OR IGNORE INTO journal_owners (thread_id, owner, idle_since) VALUES (?, ?, ?)");
  const removeOwner = db.prepare("DELETE FROM journal_owners WHERE thread_id = ? AND owner = ?");
  const updateOwner = db.prepare<[number | null, ThreadId, number | null], { thread_id: ThreadId }>(`
    UPDATE journal_owners SET idle_since = ? WHERE owner = ? AND idle_since IS NOT ? RETURNING thread_id
  `);
  const archive = db.prepare("UPDATE journal SET undo = 'null' WHERE thread_id = ?");
  const unarchive = db.prepare("UPDATE journal SET undo = '[]' WHERE thread_id = ? AND undo = 'null'");
  const remove = db.prepare("DELETE FROM journal WHERE thread_id = ?");

  const read = (threadId: ThreadId): JournalEntry[] => {
    const current = currentEntries.get(threadId);
    return current ? JSON.parse(current.entries) : [];
  };
  const write = (threadId: ThreadId, entries: JournalEntry[], undo: Undo[], next: number, questId?: QuestId, seed?: Owner) => {
    save.run(threadId, questId ?? null, JSON.stringify(entries), JSON.stringify(undo), next);
    const current = new Set(owners.all(threadId).map(({ owner }) => owner));
    const wanted = new Set(entries.flatMap(({ owner }) => owner ? [owner] : []));
    for (const owner of current) if (!wanted.has(owner)) removeOwner.run(threadId, owner);
    for (const owner of wanted) {
      if (!current.has(owner)) addOwner.run(threadId, owner, owner === seed?.owner ? seed.idle_since : null);
    }
  };
  const edit = db.transaction((
    threadId: ThreadId, change: Exclude<JournalChange, { action: "add" }> | ({ action: "add" } & JournalAdd) | { action: "undo" },
    questId?: QuestId, ownerIdleSince?: number,
  ) => {
    const current = row.get(threadId);
    const entries: JournalEntry[] = current ? JSON.parse(current.entries) : [];
    const undo: Undo[] | null = current ? JSON.parse(current.undo) : [];
    if (undo === null) throw new JournalRefusal("Unarchive this thread before editing its journal.");
    const nextId = current?.next_id ?? 1;
    if (change.action === "undo") {
      const patch = undo.pop();
      if (!patch) throw new JournalRefusal("Nothing to undo. Use list to see current entries.");
      write(threadId, restore(entries, patch), undo, nextId, questId);
      return { changed: true };
    }
    const id = change.action === "add" ? nextId.toString(16).padStart(6, "0") : undefined;
    const action = change.action === "add" ? { ...change, id: id! } : change;
    const normalized = "owner" in action && action.owner === threadId ? { ...action, owner: null } : action;
    const after = changeJournal(entries, normalized, now());
    const patch = beforeChange(entries, after);
    if (!patch.length) return { changed: false, id };
    undo.push(patch);
    const seed = "owner" in normalized && normalized.owner && ownerIdleSince !== undefined
      ? { owner: normalized.owner, idle_since: ownerIdleSince } : undefined;
    write(threadId, after, undo.slice(-50), nextId + (id ? 1 : 0), questId, seed);
    return { changed: true, id };
  });
  const fork = db.transaction((source: ThreadId, target: ThreadId) => {
    if (row.get(target)) return false;
    const current = row.get(source);
    if (!current) return false;
    const entries: JournalEntry[] = JSON.parse(current.entries);
    const doing = entries.find((entry) => !entry.owner && entry.status === "doing") ?? entries.find((entry) => entry.status === "doing");
    write(target, entries.map((entry) => ({
      ...entry, owner: null,
      status: entry.status === "verified" ? "done" : entry.status === "rejected" || (entry.status === "doing" && entry !== doing)
        ? "todo" : entry.status,
    })), [], current.next_id);
    return true;
  });
  return {
    read,
    view(threadId: ThreadId) {
      const idle = new Map(owners.all(threadId).map(({ owner, idle_since }) => [owner, idle_since]));
      return read(threadId).map((entry) => ({
        ...entry, ownerIdleSince: entry.owner ? idle.get(entry.owner) ?? null : null,
      }));
    },
    add(threadId: ThreadId, input: JournalAdd, questId?: QuestId, ownerIdleSince?: number) {
      const result = edit(threadId, { ...input, action: "add" }, questId, ownerIdleSince);
      changed(threadId);
      return result.id!;
    },
    change(threadId: ThreadId, change: Exclude<JournalChange, { action: "add" }>, questId?: QuestId, ownerIdleSince?: number) {
      if (edit(threadId, change, questId, ownerIdleSince).changed) changed(threadId);
    },
    undo(threadId: ThreadId) {
      edit(threadId, { action: "undo" });
      changed(threadId);
    },
    fork(source: ThreadId, target: ThreadId) {
      if (fork(source, target)) changed(target);
    },
    archive(threadId: ThreadId) {
      if (archive.run(threadId).changes) changed(threadId);
    },
    unarchive(threadId: ThreadId) {
      if (unarchive.run(threadId).changes) changed(threadId);
    },
    delete(threadId: ThreadId) {
      if (remove.run(threadId).changes) changed(threadId);
    },
    ownerIdle(owner: ThreadId, since: number | null) {
      for (const { thread_id } of updateOwner.all(since, owner, since)) changed(thread_id);
    },
  };
}

export type JournalStore = ReturnType<typeof createJournalStore>;
