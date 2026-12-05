import { expect, it } from "vitest";
import { traceTurns } from "../../scripts/trace-keeper-turns.ts";
import { firstLedgerHeading } from "../../src/core/ledger.ts";

it("matches typed messages, a replacement dispatch and sent wakes without attributing unrelated turns", () => {
  const quest = "qst_example";
  const holder = { thread: "thr_keeper", revision: 2, started: 3, ended: 20 };
  const data = traceTurns(quest, holder, [
    { at: 4, turn: "handoff", text: firstLedgerHeading(quest), source: "spawn", origin: "tavern" },
    { at: 8, turn: "typed", text: "Check the result" },
    { at: 9, turn: "repeat", text: "Check the result" },
    { at: 10, turn: "wake", text: `Tavern quest ${quest}.\n\nWorker finished`, origin: "tavern" },
    { at: 11, turn: "fake", text: `Tavern quest ${quest}.\n\nWorker finished`, origin: "another" },
    { at: 12, turn: "other-holder", text: `Tavern quest ${quest}.\n\nOther finished`, origin: "tavern" },
  ], [
    { id: "qmsg_handoff", at: 2, text: null }, { id: "qmsg_typed", at: 7, text: "Check the result" },
  ], [
    { id: "r1", at: 9, kind: "report", text: "Worker finished", target: null },
    { id: "r2", at: 9, kind: "report", text: "Other finished", target: "thr_other" },
  ], [{ id: 1, at: 3, kind: "keeper-replaced", thread: holder.thread }]);
  expect(data.map(({ provenance }) => provenance)).toEqual([
    "replacement dispatch: qmsg_handoff", "dispatch: qmsg_typed", "UNMATCHED",
    "outbox/report: r1", "UNMATCHED", "UNMATCHED",
  ]);
});

it("uses the accepted BB message request when an immediate tell was also queued", () => {
  const holder = { thread: "thr_home", revision: 1, started: 1, ended: null };
  const text = "Start a quest";
  const message = { request: "creq_example", source: "tell", text };
  const turns = traceTurns("qst_home", holder, [
    { ...message, turn: "queued", at: 4 },
    { ...message, turn: "duplicate", at: 5 },
    { ...message, request: "creq_wrong", text: "Other text", turn: "wrong", at: 6 },
  ], [
    { id: "inline:example", at: 2, text }, { id: "qmsg_example", at: 3, text },
  ], [], []);
  expect(turns.map(({ provenance }) => provenance)).toEqual([
    "message: creq_example", "UNMATCHED", "UNMATCHED",
  ]);
});
