import { expect, it } from "vitest";
import { changeJournal, progress, type JournalChange, type JournalEntry } from "../../src/core/journal.ts";

const at = Date.UTC(2026, 0, 1);
const add = (id: string, parent?: string) => ({ action: "add", id, text: id, parent } as const);
function apply(...changes: JournalChange[]): JournalEntry[] {
  return changes.reduce<JournalEntry[]>((entries, change) => changeJournal(entries, change, at), []);
}

it("closes a parent only after its steps and reopens it with a step", () => {
  const work = [add("a"), add("b", "a")] as const;
  expect(() => apply(...work, add("c", "b"))).toThrow(/top-level/);
  expect(() => apply(...work, { action: "done", id: "a" })).toThrow(/Finish step/);
  const done = [{ action: "done", id: "b" }, { action: "done", id: "a" }] as const;
  expect(progress(apply(...work, ...done))).toMatchObject({ done: 2, total: 2, next: null });
  expect(apply(...work, ...done, { action: "reopen", id: "b" }).map(e => e.status)).toEqual(["todo", "todo"]);
});

it("does not leave two own entries doing, including after unassigning an owner", () => {
  const entries = apply(add("a"), add("b"), { ...add("c"), owner: "thr_other" },
    { action: "start", id: "a" }, { action: "start", id: "c" }, { action: "start", id: "b" });
  expect(entries.map(e => e.status)).toEqual(["todo", "doing", "doing"]);
  expect(progress(entries).next?.id).toBe("b");
  expect(changeJournal(entries, { action: "update", id: "c", owner: null }, at).map(e => e.status))
    .toEqual(["todo", "todo", "doing"]);
});

it("keeps timed notes within 2,000 characters and records a block reason", () => {
  const changes = Array.from({ length: 8 }, (_, i): JournalChange => ({ action: "note", id: "a", text: String(i).repeat(490) }));
  const [entry] = apply(add("a"), ...changes, { action: "block", id: "a", text: "waiting for a build" });
  expect(entry!.notes.length).toBeLessThanOrEqual(2_000);
  expect(entry!.notes).not.toContain("0".repeat(490));
  expect(entry!.notes).toContain("7".repeat(490));
  expect(entry!.notes).toMatch(/2026-01-01T00:00:00.000Z Blocked: waiting for a build$/);
  expect(progress([entry!])).toMatchObject({ blocked: 1, done: 0, total: 1 });
});

it("accepts typed evidence and only the internal verdict sets verified or rejected", () => {
  const evidence = [{ kind: "command", ref: "npm test", detail: "one test passed", exitCode: 0 }] as const;
  const changes = [add("a"), add("b", "a"), { action: "done", id: "b", evidence }, { action: "done", id: "a" }] as const;
  expect(apply(...changes, { action: "verdict", id: "b", status: "verified" })[1]).toMatchObject({ status: "verified", evidence });
  expect(apply(...changes, { action: "verdict", id: "b", status: "rejected" }).map(e => e.status)).toEqual(["todo", "rejected"]);
  expect(() => apply(add("a"), { action: "verdict", id: "a", status: "verified" })).toThrow(/Mark.*done/);
});

it("bounds text and the number of entries", () => {
  const adds = Array.from({ length: 201 }, (_, i) => add(i.toString(16)));
  expect(() => apply(...adds)).toThrow(/200/);
  expect(() => apply({ ...add("a"), text: "é".repeat(501) })).toThrow(/500/);
  expect(() => apply({ ...add("a"), text: " " })).toThrow(/non-empty text/);
});

it("can move between levels and reorders siblings without losing the steps", () => {
  const entries = apply(add("a"), add("b"), add("c", "a"), add("d", "b"), { action: "move", id: "c", parent: "b", before: "d" });
  expect(entries.map(e => [e.id, e.parent])).toEqual([["a", null], ["b", null], ["c", "b"], ["d", "b"]]);
  expect(() => changeJournal(entries, { action: "move", id: "b", parent: "a" }, at)).toThrow(/Move its steps/);
  expect(() => changeJournal(entries, { action: "move", id: "a", before: "c" }, at)).toThrow(/sibling/);
});
