import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openDatabase, type Database } from "../../src/store/db.ts";
import { createJournalStore } from "../../src/store/journal.ts";

let host: ReturnType<typeof createFakePluginHost>;
let db: Database;
let journal: ReturnType<typeof createJournalStore>;
const T = "thr_a" as never;
beforeEach(() => { host = createFakePluginHost(); db = openDatabase(host.bb.storage); journal = createJournalStore(db, () => undefined, () => 0); });
afterEach(() => host.harness.lifecycle.dispose());

it("J1: a clear receipt names its own change and never undoes an intervening agent note", () => {
  const a = journal.add(T, { text: "Ship it" });
  const b = journal.add(T, { text: "Write docs" });
  journal.change(T, { action: "done", id: a });
  journal.editFromClient(T, { action: "clear" });
  const historyId = journal.notebook(T).history.at(-1)!.id;
  journal.change(T, { action: "note", id: b, text: "Agent finding" });
  expect(() => journal.editFromClient(T, { action: "undo", historyId })).toThrow("The journal changed; undo from History.");
  expect(() => journal.editFromClient(T, { action: "undo" })).toThrow(/someone else/);
  expect(journal.read(T)).toMatchObject([{ id: b, notes: expect.stringContaining("Agent finding") }]);
  journal.undo(T);
  journal.editFromClient(T, { action: "undo", historyId });
  expect(journal.read(T)).toMatchObject([{ id: a, status: "done" }, { id: b }]);
});

it("J2: the agent cannot undo the user's last tick", () => {
  const a = journal.add(T, { text: "Check the build" });
  journal.editFromClient(T, { action: "done", id: a });
  expect(() => journal.undo(T)).toThrow(/someone else/);
  expect(journal.read(T)[0]!.status).toBe("done");
});

it("J3: the maker cannot undo a Warden's verdict, even after undoing a later note", () => {
  const a = journal.add(T, { text: "Fix parser" });
  journal.change(T, { action: "done", id: a });
  journal.change(T, { action: "verdict", id: a, status: "rejected" });
  journal.change(T, { action: "note", id: a, text: "Review arrived" });
  journal.undo(T);
  expect(() => journal.undo(T)).toThrow(/someone else/);
  expect(journal.read(T)[0]!.status).toBe("rejected");
});
