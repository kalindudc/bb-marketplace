import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { KEEPER_NAMES } from "../../src/core/names.ts";
import { resolveThreadIdentity } from "../../src/server/identity.ts";
import { openDatabase, type Database } from "../../src/store/db.ts";
import { readHistory } from "../../src/store/history.ts";
import { createQuest, readQuest } from "../../src/store/quests.ts";
import { readSlot, replaceKeeper } from "../../src/store/slots.ts";

let db: Database;
let dispose: () => Promise<void>;
beforeEach(() => {
  const { bb, harness } = createFakePluginHost();
  dispose = () => harness.lifecycle.dispose();
  db = openDatabase(bb.storage);
});
afterEach(() => dispose());

function quest(kind: "home" | "quest" | "outpost" = "quest", threadId = "thr_keeper", name = "Wren") {
  return createQuest(db, {
    kind, shortName: "sample", title: "Sample quest", mandate: "Done when checked",
    keeper: { name, threadId },
  }, 100);
}

it("advances the slot, fences the old Keeper and records the replacement in its quest", () => {
  const { questId } = quest();
  const other = quest("quest", "thr_other");
  db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES (?, ?, ?, ?, ?, ?)")
    .run("thr_worker", questId, "smith", "Juno", "example", "active");

  const result = replaceKeeper(db, questId, 1, "thr_new", "Context spent", 200);
  expect(result.effects).toEqual([
    { kind: "fence-holder", threadId: "thr_keeper" },
    { kind: "void-unused-grants", issuerThreadId: "thr_keeper" },
    { kind: "route-deliveries-to-slot", threadId: "thr_keeper", questId },
  ]);
  expect(KEEPER_NAMES).toContain(result.slot.name);
  expect(readSlot(db, questId)).toEqual({ questId, name: result.slot.name, revision: 2, threadId: "thr_new" });
  expect(resolveThreadIdentity(db, "thr_keeper")).toEqual({
    questId, questKind: "quest", job: "keeper", revision: 1, name: "Wren", state: "fenced",
  });
  expect(resolveThreadIdentity(db, "thr_new")).toEqual({
    questId, questKind: "quest", job: "keeper", revision: 2, name: result.slot.name, state: "current",
  });
  expect(resolveThreadIdentity(db, "thr_worker")).toEqual({ questId, questKind: "quest", job: "smith" });
  expect(resolveThreadIdentity(db, "thr_unrelated")).toBeUndefined();
  expect(readHistory(db, questId, 10)).toEqual([{
    questId, at: 200, kind: "keeper-replaced",
    detail: { oldThreadId: "thr_keeper", newThreadId: "thr_new", oldName: "Wren", newName: result.slot.name,
      line: `${result.slot.name} took over from Wren`, reason: "Context spent", revision: 2 },
  }]);
  expect(readHistory(db, other.questId, 10)).toEqual([]);
  expect(readQuest(db, questId)).toMatchObject({ title: "Sample quest", state: "open" });
});

it("skips live names and this quest’s former names even when the word pool is exhausted", () => {
  const [first, second, ...live] = KEEPER_NAMES;
  const { questId } = quest("quest", "thr_keeper", first);
  for (const name of live) quest("quest", `thr_${name.toLowerCase()}`, name);
  expect(replaceKeeper(db, questId, 1, "thr_new", "First handoff", 200).slot.name).toBe(second);
  expect(replaceKeeper(db, questId, 2, "thr_next", "Second handoff", 300).slot.name).toBe(`${first} 2`);
  expect(replaceKeeper(db, questId, 3, "thr_latest", "Third handoff", 400).slot.name).toBe(`${second} 2`);
});

it("rolls back the fence and new holder if the history write fails", () => {
  const { questId } = quest();
  db.exec("CREATE TRIGGER fail_history BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT, 'history unavailable'); END");
  expect(() => replaceKeeper(db, questId, 1, "thr_new", "Context spent", 200)).toThrow("history unavailable");
  expect(readSlot(db, questId)?.revision).toBe(1);
  expect(resolveThreadIdentity(db, "thr_keeper")).toMatchObject({ state: "current" });
  expect(resolveThreadIdentity(db, "thr_new")).toBeUndefined();
  expect(readHistory(db, questId, 10)).toEqual([]);
});

it("refuses stale revisions and never lets a former holder start another slot", () => {
  const { questId } = quest();
  replaceKeeper(db, questId, 1, "thr_new", "Context spent", 200);
  expect(() => replaceKeeper(db, questId, 1, "thr_racing", "Stale request", 201)).toThrow(/revision/);
  expect(() => quest("quest", "thr_keeper")).toThrow();
  expect(readSlot(db, questId)?.threadId).toBe("thr_new");
  expect(db.prepare("SELECT quest_id FROM quests").all()).toHaveLength(1);
  expect(readHistory(db, questId, 10)).toHaveLength(1);
});

it("refuses to replace a Keeper with the same holder or a worker thread", () => {
  const { questId } = quest();
  db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES (?, ?, ?, ?, ?, ?)")
    .run("thr_worker", questId, "smith", "Juno", "example", "active");
  expect(() => replaceKeeper(db, questId, 1, "thr_keeper", "Same holder", 200)).toThrow(/different Keeper thread/);
  expect(() => replaceKeeper(db, questId, 1, "thr_worker", "Worker candidate", 200)).toThrow(/worker thread/);
  expect(readSlot(db, questId)).toMatchObject({ threadId: "thr_keeper", revision: 1 });
  expect(resolveThreadIdentity(db, "thr_worker")).toMatchObject({ job: "smith" });
  expect(readHistory(db, questId, 10)).toEqual([]);
});

it("only permits one home quest", () => {
  const home = quest("home");
  expect(resolveThreadIdentity(db, "thr_keeper")).toMatchObject({ questId: home.questId, questKind: "home" });
  expect(() => quest("home", "thr_second_home")).toThrow();
});

it("only links quests to an actual outpost", () => {
  const home = quest("home");
  const outpost = quest("outpost", "thr_outpost");
  const input = {
    kind: "quest", shortName: "sample", title: "Sample", mandate: "Done when checked",
    keeper: { name: "Ada", threadId: "thr_quest" },
  } as const;
  expect(() => createQuest(db, { ...input, outpostId: home.questId }, 100)).toThrow(/not an outpost/);
  expect(createQuest(db, { ...input, outpostId: outpost.questId }, 100).outpostId).toBe(outpost.questId);
});
