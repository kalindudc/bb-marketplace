import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openDatabase, type Database } from "../../src/store/db.ts";
import { createJournalStore } from "../../src/store/journal.ts";

let host: ReturnType<typeof createFakePluginHost>;
let db: Database;
let journal: ReturnType<typeof createJournalStore>;
beforeEach(() => {
  host = createFakePluginHost();
  db = openDatabase(host.bb.storage);
  journal = createJournalStore(db, () => undefined, () => 0);
});
afterEach(() => host.harness.lifecycle.dispose());

it("limits undo to 50 touched-entry patches under 60 KB on a twenty-entry journal", () => {
  for (let i = 0; i < 20; i++) journal.add("test", { text: "x".repeat(500) });
  const id = journal.read("test")[0]!.id;
  journal.change("test", { action: "update", id, text: "oldest" });
  for (let i = 0; i < 50; i++) journal.change("test", { action: "update", id, text: String(i).padEnd(499, "x") });
  const { undo } = db.prepare<[], { undo: string }>("SELECT undo FROM journal").get()!;
  expect(JSON.parse(undo)).toHaveLength(50);
  expect(Buffer.byteLength(undo)).toBeLessThan(60_000);
  for (let i = 0; i < 50; i++) journal.undo("test");
  expect(journal.read("test")[0]?.text).toBe("oldest");
  expect(() => journal.undo("test")).toThrow(/Nothing to undo/);
});

it("restores exact order and entry data; never recycles ids after delete or undo", () => {
  const a = journal.add("test", { text: "parent" });
  const b = journal.add("test", { text: "child", parent: a });
  const c = journal.add("test", { text: "last" });
  const before = journal.read("test");
  journal.change("test", { action: "move", id: c, before: a });
  journal.change("test", { action: "move", id: c, before: a });
  journal.change("test", { action: "reopen", id: c });
  journal.undo("test");
  expect(journal.read("test")).toEqual(before);
  journal.change("test", { action: "done", id: b });
  journal.change("test", { action: "delete", id: a });
  journal.undo("test");
  expect(journal.read("test").map(e => [e.id, e.status])).toEqual([[a, "todo"], [b, "done"], [c, "todo"]]);
  journal.change("test", { action: "delete", id: a });
  const d = journal.add("test", { text: "new" });
  journal.undo("test");
  const e = journal.add("test", { text: "newer" });
  expect(new Set([a, b, c, d, e]).size).toBe(5);
  expect(e).toMatch(/^[a-f0-9]{6,}$/);
});

it("drops undo on archive, refuses edits there and does not restore undo on unarchive", () => {
  const id = journal.add("test", { text: "old" });
  journal.archive("test");
  expect(journal.read("test")[0]?.id).toBe(id);
  expect(() => journal.undo("test")).toThrow(/Unarchive/);
  expect(() => journal.change("test", { action: "done", id })).toThrow(/Unarchive/);
  journal.unarchive("test");
  expect(() => journal.undo("test")).toThrow(/Nothing to undo/);
});

it("keeps redo bounded with undo, restores entry stamps, and drops redo on a new write or archive", () => {
  const id = journal.add("test", { text: "proof" });
  journal.editFromClient("test", { action: "done", id });
  journal.editFromClient("test", { action: "undo" });
  expect(journal.notebook("test")).toMatchObject({ canRedo: true, entries: [{ status: "todo", doneAt: null }] });
  const restarted = createJournalStore(db, () => undefined, () => 99);
  restarted.editFromClient("test", { action: "redo" });
  expect(restarted.notebook("test")).toMatchObject({ canRedo: false, entries: [{ status: "done", doneAt: 0 }] });
  restarted.editFromClient("test", { action: "undo" });
  restarted.editFromClient("test", { action: "note", id, text: "new branch" });
  expect(() => restarted.editFromClient("test", { action: "redo" })).toThrow(/Nothing to redo/);
  restarted.editFromClient("test", { action: "undo" });
  restarted.archive("test");
  expect(restarted.notebook("test")).toMatchObject({ readOnly: true, canUndo: false, canRedo: false });
  restarted.unarchive("test");
  expect(() => restarted.editFromClient("test", { action: "redo" })).toThrow(/Nothing to redo/);
});

it("reads existing undo patches without inventing when they happened", () => {
  const old = [{ id: "000001", text: "legacy", status: "todo", parent: null, owner: null, notes: "", evidence: [] }];
  db.prepare("INSERT INTO journal (thread_id, entries, undo, next_id) VALUES (?, ?, ?, 2)").run("old",
    JSON.stringify(old), JSON.stringify([[{ id: "000001", entry: null, index: -1 }]]));
  expect(journal.notebook("old")).toMatchObject({ canUndo: true, canRedo: false,
    entries: [{ id: "000001", createdAt: null }], history: [{ at: null, entryIds: ["000001"] }],
  });
  journal.undo("old");
  expect(journal.read("old")).toEqual([]);
  journal.editFromClient("old", { action: "redo" });
  expect(journal.read("old")).toEqual(old);
});

it("copies fork entries but no undo or delegated ownership and leaves the original alone", () => {
  const a = journal.add("source", { text: "parent", owner: "thr_leaf" });
  const b = journal.add("source", { text: "step", parent: a });
  journal.fork("source", "fork");
  expect(journal.read("fork").map(e => [e.id, e.parent, e.owner])).toEqual([[a, null, null], [b, a, null]]);
  expect(() => journal.undo("fork")).toThrow(/Nothing to undo/);
  expect(journal.add("fork", { text: "new" })).not.toBe(b);
  expect(journal.read("source")).toHaveLength(2);
});
