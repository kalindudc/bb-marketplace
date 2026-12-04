import { changeJournal, closed, type JournalAdd, type JournalChange, type JournalEntry, JournalRefusal } from "../core/journal.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "./db.ts";

type Actor = "user" | "agent" | "warden";
type StampedEntry = JournalEntry & { stamp?: { createdAt: number | null; updatedAt: number; doneAt: number | null; addedByUser: boolean } };
type Before = { id: string; entry: StampedEntry | null; index: number };
type Undo = Before[];
type JournalEdit = Exclude<JournalChange, { action: "add" }> | ({ action: "add" } & JournalAdd) | { action: "undo" } | { action: "redo" };
type History = {
  id: number; at: number | null; actor: Actor; action: JournalEdit["action"] | "change"; entryIds: string[]; title: string | null;
};
type Activity = { redo: Undo[]; history: History[] };
type Row = { entries: string; undo: string; activity: string; next_id: number };
const emptyActivity = (): Activity => ({ redo: [], history: [] });
const limit = 50;
type Owner = { owner: ThreadId; idle_since: number | null };

function readActivity(current: Row | undefined, undo: Undo[] | null): Activity {
  const activity: Activity = current ? JSON.parse(current.activity) : emptyActivity();
  if (!activity.history.length && undo?.length) {
    // Old patches carry entry IDs but no actor or timestamp.
    activity.history = undo.map((patch, i) => ({
      id: i - limit, at: null, actor: "agent", action: "change", entryIds: patch.map(e => e.id), title: null,
    }));
  }
  return activity;
}

function beforeChange(before: StampedEntry[], after: StampedEntry[]): Undo {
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

function restore(entries: StampedEntry[], patch: Undo): StampedEntry[] {
  const touched = new Set(patch.map(({ id }) => id));
  const restored = entries.filter(({ id }) => !touched.has(id));
  for (const { entry, index } of patch.sort((a, b) => a.index - b.index)) {
    if (entry) restored.splice(index, 0, entry);
  }
  return restored;
}

export function createJournalStore(db: Database, changed: (threadId: ThreadId) => void, now = Date.now) {
  const row = db.prepare<[ThreadId], Row>("SELECT entries, undo, activity, next_id FROM journal WHERE thread_id = ?");
  const currentEntries = db.prepare<[ThreadId], Pick<Row, "entries">>("SELECT entries FROM journal WHERE thread_id = ?");
  const save = db.prepare(`
    INSERT INTO journal (thread_id, quest_id, entries, undo, activity, next_id) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (thread_id) DO UPDATE SET quest_id = coalesce(excluded.quest_id, journal.quest_id),
      entries = excluded.entries, undo = excluded.undo, activity = excluded.activity, next_id = excluded.next_id
  `);
  const owners = db.prepare<[ThreadId], Owner>("SELECT owner, idle_since FROM journal_owners WHERE thread_id = ?");
  const addOwner = db.prepare("INSERT OR IGNORE INTO journal_owners (thread_id, owner, idle_since) VALUES (?, ?, ?)");
  const removeOwner = db.prepare("DELETE FROM journal_owners WHERE thread_id = ? AND owner = ?");
  const updateOwner = db.prepare<[number | null, ThreadId, number | null], { thread_id: ThreadId }>(`
    UPDATE journal_owners SET idle_since = ? WHERE owner = ? AND idle_since IS NOT ? RETURNING thread_id
  `);
  const archive = db.prepare("UPDATE journal SET undo = 'null', activity = json_set(activity, '$.redo', json('[]')) WHERE thread_id = ?");
  const unarchive = db.prepare("UPDATE journal SET undo = '[]' WHERE thread_id = ? AND undo = 'null'");
  const remove = db.prepare("DELETE FROM journal WHERE thread_id = ?");

  const entriesFrom = (current: Pick<Row, "entries"> | undefined): StampedEntry[] => current ? JSON.parse(current.entries) : [];
  const read = (threadId: ThreadId): JournalEntry[] => entriesFrom(currentEntries.get(threadId)).map(({ stamp, ...entry }) => entry);
  const withIdle = <T extends JournalEntry>(threadId: ThreadId, entries: T[]) => {
    const idle = new Map(owners.all(threadId).map(({ owner, idle_since }) => [owner, idle_since]));
    return entries.map((entry) => ({ ...entry, ownerIdleSince: entry.owner ? idle.get(entry.owner) ?? null : null }));
  };
  const write = (threadId: ThreadId, entries: StampedEntry[], undo: Undo[], activity: Activity, next: number, questId?: QuestId, seed?: Owner) => {
    save.run(threadId, questId ?? null, JSON.stringify(entries), JSON.stringify(undo), JSON.stringify(activity), next);
    const current = new Set(owners.all(threadId).map(({ owner }) => owner));
    const wanted = new Set(entries.flatMap(({ owner }) => owner ? [owner] : []));
    for (const owner of current) if (!wanted.has(owner)) removeOwner.run(threadId, owner);
    for (const owner of wanted) {
      if (!current.has(owner)) addOwner.run(threadId, owner, owner === seed?.owner ? seed.idle_since : null);
    }
  };
  const edit = db.transaction((
    threadId: ThreadId, change: JournalEdit,
    questId?: QuestId, ownerIdleSince?: number, actor: Actor = change.action === "verdict" ? "warden" : "agent",
  ) => {
    const current = row.get(threadId);
    const entries = entriesFrom(current);
    const undo: Undo[] | null = current ? JSON.parse(current.undo) : [];
    if (undo === null) throw new JournalRefusal("Unarchive this thread before editing its journal.");
    const activity = readActivity(current, undo);
    const at = now();
    const nextId = current?.next_id ?? 1;
    const record = (patch: Undo, title: string | null = null) => {
      activity.history.push({
        id: Math.max(0, activity.history.at(-1)?.id ?? 0) + 1, at, actor, action: change.action,
        entryIds: patch.map(({ id }) => id), title,
      });
      activity.history = activity.history.slice(-limit);
    };
    if (change.action === "undo" || change.action === "redo") {
      const taking = change.action === "undo" ? undo : activity.redo;
      const receiving = change.action === "undo" ? activity.redo : undo;
      const patch = taking.pop();
      if (!patch) throw new JournalRefusal(`Nothing to ${change.action}. Use list to see current entries.`);
      const after = restore(entries, patch);
      receiving.push(beforeChange(entries, after));
      record(patch);
      write(threadId, after, undo, activity, nextId, questId);
      return { changed: true };
    }
    const id = change.action === "add" ? nextId.toString(16).padStart(6, "0") : undefined;
    const action = change.action === "add" ? { ...change, id: id! } : change;
    const normalized = "owner" in action && action.owner === threadId ? { ...action, owner: null } : action;
    const previous = new Map(entries.map(entry => [entry.id, entry]));
    const after = changeJournal(entries, normalized, at).map(entry => {
      const old = previous.get(entry.id);
      if (entry === old) return old;
      return { ...entry, stamp: {
        createdAt: old ? old.stamp?.createdAt ?? null : at,
        updatedAt: at,
        doneAt: closed(entry) ? old && closed(old) ? old.stamp?.doneAt ?? null : at : null,
        addedByUser: old ? old.stamp?.addedByUser ?? false : actor === "user",
      } };
    });
    const patch = beforeChange(entries, after);
    if (!patch.length) return { changed: false, id };
    undo.push(patch);
    activity.redo = [];
    const target = "id" in action ? (after.find(e => e.id === action.id) ?? previous.get(action.id)) : null;
    record(patch, target?.text.slice(0, 120) ?? null);
    const seed = "owner" in normalized && normalized.owner && ownerIdleSince !== undefined
      ? { owner: normalized.owner, idle_since: ownerIdleSince } : undefined;
    write(threadId, after, undo.slice(-limit), activity, nextId + (id ? 1 : 0), questId, seed);
    return { changed: true, id };
  });
  const fork = db.transaction((source: ThreadId, target: ThreadId) => {
    if (row.get(target)) return false;
    const current = row.get(source);
    if (!current) return false;
    const entries = entriesFrom(current);
    const doing = entries.find((entry) => !entry.owner && entry.status === "doing") ?? entries.find((entry) => entry.status === "doing");
    write(target, entries.map((entry) => ({
      ...entry, owner: null,
      status: entry.status === "verified" ? "done" : entry.status === "rejected" || (entry.status === "doing" && entry !== doing)
        ? "todo" : entry.status,
    })), [], emptyActivity(), current.next_id);
    return true;
  });
  return {
    read,
    view(threadId: ThreadId) {
      return withIdle(threadId, read(threadId));
    },
    notebook(threadId: ThreadId) {
      const current = row.get(threadId);
      const undo: Undo[] | null = current ? JSON.parse(current.undo) : [];
      const { history, redo } = readActivity(current, undo);
      const entries = withIdle(threadId, entriesFrom(current)).map(({ stamp, ...entry }) => ({
        ...entry, createdAt: stamp?.createdAt ?? null, updatedAt: stamp?.updatedAt ?? null,
        doneAt: stamp?.doneAt ?? null, addedByUser: stamp?.addedByUser ?? false,
      }));
      return { entries, history, canUndo: !!undo?.length, canRedo: !!redo.length, readOnly: undo === null };
    },
    editFromClient(threadId: ThreadId, change: JournalEdit) {
      if (edit(threadId, change, undefined, undefined, "user").changed) changed(threadId);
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
