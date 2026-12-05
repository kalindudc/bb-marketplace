import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { bbTurns, traceTurns } from "../../scripts/trace-keeper-turns.ts";
import { turnTable } from "../live/phase6-support.ts";

it("reads the requested message when bb's acceptance carries only the request ID", () => {
  using db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, sequence INTEGER, thread_id TEXT, turn_id TEXT, type TEXT, created_at INTEGER, data TEXT)");
  const append = db.prepare("INSERT INTO events VALUES (NULL, ?, 'thr_sample', 'turn', ?, ?, ?)");
  append.run(1, "client/turn/requested", 1, JSON.stringify({ requestId: "creq_sample", source: "tell", input: [{ type: "text", text: "Fixture input" }] }));
  append.run(2, "turn/input/accepted", 2, JSON.stringify({ clientRequestId: "creq_sample" }));
  append.run(3, "turn/started", 3, "{}");
  expect(bbTurns(db, "thr_sample")).toMatchObject([{ turn: "turn", request: "creq_sample", text: "Fixture input" }]);
});

it("traces an adopted Keeper's user seed and close answer, not the internal close effect", () => {
  using db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY, sequence INTEGER, thread_id TEXT, turn_id TEXT, type TEXT, created_at INTEGER, data TEXT);
    INSERT INTO events VALUES
      (1, 1, 'thr_sample', NULL, 'client/turn/requested', 1, '{"requestId":"creq_seed","source":"spawn","input":[{"type":"text","text":"Seed"}]}'),
      (2, 2, 'thr_sample', 'turn', 'turn/input/accepted', 2, '{"clientRequestId":"creq_seed"}'),
      (3, 3, 'thr_sample', 'turn', 'turn/started', 3, '{}');
    CREATE TABLE history (id INTEGER, quest_id TEXT, kind TEXT, detail TEXT);
    INSERT INTO history VALUES (1, 'qst_sample', 'quest-adopted', '{"threadId":"thr_sample"}');
    CREATE TABLE outbox (id TEXT, kind TEXT, payload TEXT, not_before INTEGER, quest_id TEXT, state TEXT, target_thread_id TEXT);
    CREATE TABLE transcript_receipts (id TEXT, packet_hash TEXT, thread_id TEXT);
    INSERT INTO outbox VALUES
      ('ask-effect:fixture','ask-effect','fixture',4,'qst_sample','sent',NULL),
      ('ask-answer:fixture','answer','Ask fixture v1 was answered: Close',4,'qst_sample','sent',NULL);
    INSERT INTO events VALUES
      (4, 4, 'thr_sample', NULL, 'client/turn/requested', 5, '{"requestId":"creq_answer","source":"tell","originPluginId":"tavern","input":[{"type":"text","text":"Tavern quest qst_sample.\\n\\nAsk fixture v1 was answered: Close"}]}'),
      (5, 5, 'thr_sample', 'answer', 'turn/input/accepted', 6, '{"clientRequestId":"creq_answer"}'),
      (6, 6, 'thr_sample', 'answer', 'turn/started', 7, '{}');`);
  expect(turnTable(db, db, "qst_sample", "thr_sample", "Keeper")).toMatchObject([
    { turn: "turn", cause: "message: creq_seed" }, { turn: "answer", cause: "outbox/answer: ask-answer:fixture" },
  ]);
});

it("matches typed messages, a replacement dispatch and sent wakes without attributing unrelated turns", () => {
  const quest = "qst_example";
  const holder = { thread: "thr_keeper", revision: 2, started: 3, ended: 20 };
  const data = traceTurns(quest, holder, [
    { at: 4, turn: "handoff", text: "You are Cove, Keeper of “Check the build”, taking over from Wren. Read the quest ledger for current decisions and open work.", source: "spawn", origin: "tavern" },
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

it("traces each scheduled tick by its stable marker even when its note is shortened", () => {
  const quest = "qst_example";
  const holder = { thread: "thr_keeper", revision: 2, started: 1, ended: null };
  const marker = (number: number) => `Your wake sample #${number} (approves nothing):`;
  const trace = traceTurns(quest, holder, [1, 1, 2].map((number, index) => ({
    at: 5 + index, turn: String(index), origin: "tavern-lab", text: `Tavern quest ${quest}.\n\n${marker(number)} "short…`,
  })), [], [1, 2].map(number => ({
    at: number, target: null, kind: "wake", id: `wake:sample:${number}`, text: `${marker(number)} "long note"`,
  })), []);
  expect(trace.map(({ provenance }) => provenance)).toEqual(["outbox/wake: wake:sample:1", "UNMATCHED", "outbox/wake: wake:sample:2"]);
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
