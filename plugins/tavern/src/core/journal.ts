export const journalStatuses = ["todo", "doing", "done", "blocked", "verified", "rejected"] as const;
export const evidenceKinds = ["command", "file", "url", "pr", "note"] as const;
export const journalActions = ["add", "start", "done", "block", "reopen", "note", "update", "move", "delete", "clear", "list", "get", "undo"] as const;

export type Evidence = {
  kind: typeof evidenceKinds[number];
  ref: string;
  detail?: string;
  exitCode?: number;
};
export type JournalEntry = {
  id: string;
  text: string;
  parent: string | null;
  owner: string | null;
  status: typeof journalStatuses[number];
  evidence: readonly Evidence[];
  notes: string;
};

export type JournalAdd = { text: string; parent?: string | null; owner?: string | null };
export type JournalChange =
  | ({ action: "add"; id: string } & JournalAdd)
  | { action: "start"; id: string; owner?: string | null }
  | { action: "done"; id: string; evidence?: readonly Evidence[] }
  | { action: "note" | "block"; id: string; text: string }
  | { action: "update"; id: string; text?: string; owner?: string | null }
  | { action: "move"; id: string; parent?: string | null; before?: string | null }
  | { action: "delete" | "reopen"; id: string }
  | { action: "clear"; all?: boolean }
  | { action: "verdict"; id: string; status: "verified" | "rejected" };

export class JournalRefusal extends Error {}

export function closed(entry: JournalEntry): boolean {
  return entry.status === "done" || entry.status === "verified";
}

export function journalOrder<T extends JournalEntry>(entries: readonly T[]): T[] {
  const steps = new Map<string, T[]>();
  for (const entry of entries) {
    if (!entry.parent) continue;
    const siblings = steps.get(entry.parent);
    if (siblings) siblings.push(entry);
    else steps.set(entry.parent, [entry]);
  }
  return entries.flatMap((entry) => entry.parent ? [] : [entry, ...(steps.get(entry.id) ?? [])]);
}

export function progress(entries: readonly JournalEntry[]) {
  const open = journalOrder(entries).filter((entry) => !closed(entry));
  const waiting = new Set(open.map(({ parent }) => parent));
  const next = open.find((e) => !e.owner && e.status === "doing")
    ?? open.find((e) => !e.owner && e.status !== "blocked" && !waiting.has(e.id))
    ?? open.find((e) => e.status !== "blocked" && !waiting.has(e.id))
    ?? open[0];
  return {
    done: entries.length - open.length,
    total: entries.length,
    blocked: open.filter((e) => e.status === "blocked").length,
    next: next ? { id: next.id, text: next.text, status: next.status } : null,
  };
}

function text(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > 500) {
    throw new JournalRefusal(`Provide non-empty text for ${label}, at most 500 characters.`);
  }
  return trimmed;
}

function appendNote(notes: string, line: string): string {
  const lines = [...(notes ? notes.split("\n") : []), line];
  while (lines.join("\n").length > 2_000) lines.shift();
  return lines.join("\n");
}

function checkedEvidence(items: readonly Evidence[]): Evidence[] {
  if (items.length > 8) throw new JournalRefusal("Provide at most 8 evidence items.");
  return items.map((item) => ({
    ...item, ref: text(item.ref, "the evidence ref"),
    ...(item.detail === undefined ? {} : { detail: text(item.detail, "the evidence detail") }),
  }));
}

export function changeJournal(entries: readonly JournalEntry[], change: JournalChange, now: number): JournalEntry[] {
  const find = (id: string) => {
    const entry = entries.find((e) => e.id === id);
    if (!entry) throw new JournalRefusal(`Entry ${id} was not found. Use list for current ids.`);
    return entry;
  };
  const checkParent = (id: string, isClosed: boolean) => {
    const parent = find(id);
    if (parent.parent) throw new JournalRefusal("Use a top-level entry as the parent; steps cannot have steps.");
    if (!isClosed && closed(parent)) throw new JournalRefusal("Reopen the parent before adding an open step.");
  };
  if (change.action === "clear") return change.all ? [] : entries.filter((e) => !closed(e));
  if (change.action === "add") {
    if (entries.length >= 200) throw new JournalRefusal("The journal holds 200 entries. Clear completed entries first.");
    if (change.parent) checkParent(change.parent, false);
    return [...entries, {
      id: change.id, text: text(change.text, "the entry"), parent: change.parent ?? null,
      owner: change.owner ?? null, status: "todo", evidence: [], notes: "",
    }];
  }

  const entry = find(change.id);
  const steps = entries.filter((e) => e.parent === entry.id);
  const openStep = steps.find((e) => !closed(e));
  const replace = (next: JournalEntry) => entries.map((e) => {
    if (e === entry) {
      return next.status === e.status && next.text === e.text && next.owner === e.owner
        && next.notes === e.notes && next.evidence === e.evidence ? e : next;
    }
    if (e.id === entry.parent && closed(e) && !closed(next)) return { ...e, status: "todo" as const };
    if (!next.owner && next.status === "doing" && !e.owner && e.status === "doing") return { ...e, status: "todo" as const };
    return e;
  });
  const withNote = (value: string, prefix = "") =>
    appendNote(entry.notes, `${new Date(now).toISOString()} ${prefix}${text(value, "the note").replace(/[\r\n]+/g, " ")}`);
  const requireOpen = () => {
    if (closed(entry)) throw new JournalRefusal(`Reopen ${entry.id} first.`);
  };

  switch (change.action) {
    case "start":
      requireOpen();
      return replace({ ...entry, status: "doing", owner: change.owner === undefined ? entry.owner : change.owner });
    case "done":
      if (openStep) throw new JournalRefusal(`Finish step ${openStep.id} before closing its parent.`);
      if (entry.status === "verified") throw new JournalRefusal("This entry is already verified. Reopen it before changing its evidence.");
      return replace({ ...entry, status: "done", evidence: change.evidence === undefined ? entry.evidence : checkedEvidence(change.evidence) });
    case "block":
      requireOpen();
      return replace({ ...entry, status: "blocked", notes: withNote(change.text, "Blocked: ") });
    case "reopen":
      return replace({ ...entry, status: "todo" });
    case "note":
      return replace({ ...entry, notes: withNote(change.text) });
    case "update":
      return replace({
        ...entry, text: change.text === undefined ? entry.text : text(change.text, "the entry"),
        owner: change.owner === undefined ? entry.owner : change.owner,
        status: change.text !== undefined && entry.status === "verified" ? "todo" : entry.status,
      });
    case "move": {
      const parent = change.parent === undefined ? entry.parent : change.parent;
      if (parent === entry.id) throw new JournalRefusal("Choose another top-level entry as the parent.");
      if (parent !== entry.parent && parent) {
        if (steps.length) throw new JournalRefusal("Move its steps elsewhere before turning a parent into a step.");
        checkParent(parent, closed(entry));
      }
      if (change.before === entry.id) {
        if (parent === entry.parent) return [...entries];
        throw new JournalRefusal("Use a different sibling, or omit before to append.");
      }
      const before = change.before ? find(change.before) : null;
      if (before && before.parent !== parent) throw new JournalRefusal("Choose a sibling for before, or omit it to append.");
      const next = entries.filter((e) => e !== entry);
      let position = before ? next.indexOf(before) : next.length;
      if (!before) {
        while (position > 0 && next[position - 1]!.parent !== parent) position--;
        if (position === 0) position = next.length;
      }
      if (entries[position] === entry && parent === entry.parent) return [...entries];
      next.splice(position, 0, { ...entry, parent });
      return next;
    }
    case "delete":
      if (openStep) throw new JournalRefusal(`Finish, move or delete step ${openStep.id} first.`);
      return entries.filter((e) => e !== entry && e.parent !== entry.id);
    case "verdict":
      if (entry.status !== "done") throw new JournalRefusal("Mark this entry done before submitting a Warden verdict.");
      return replace({ ...entry, status: change.status });
  }
}
