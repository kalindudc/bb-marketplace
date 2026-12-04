import { createHash } from "node:crypto";
import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDispatchHandler } from "../../src/server/dispatch.ts";
import { observeAssistantText } from "../../src/server/events.ts";
import { classifyDispatch } from "../../src/server/provenance.ts";
import { openDatabase, type Database } from "../../src/store/db.ts";
import { createQuest } from "../../src/store/quests.ts";
import { readTypedMessage } from "../../src/store/typed-messages.ts";

const text = (value: string) => ({ type: "text" as const, text: value, mentions: [] });
const thread = makeThreadResponse({ id: "thr_keeper" });
const app = { initiator: "user", origin: "app", senderThreadId: null, originPluginId: null } as const;
const inline = makeMessageDispatchHookContext({ ...app, thread, input: { blocks: [text("inline")], text: "inline" } });
const queued = (id: string, at: number, value = id) => makeQueueEntry({
  ...app, id, threadId: thread.id, createdAt: at, content: [text(value)],
});

it.each([
  ["inline composer", {}, "typed"],
  ["composer steer", { attempt: "join-turn" }, "typed"],
  ["agent tell", { initiator: "agent", origin: "cli", senderThreadId: "thr_sender" }, "relayed"],
  ["CLI with no sender", { origin: "cli" }, "typed"],
  ["follow-up with no origin", { origin: null }, "typed"],
  ["raven", { origin: "plugin", originPluginId: "tavern" }, "plugin"],
  ["plugin composer submission", { experimental_submission: { pluginId: "example", data: null } }, "plugin"],
  ["core retry", { initiator: "system", origin: null }, "reattempt"],
  ["rowless mixed", { initiator: "mixed", origin: "mixed" }, "relayed"],
] as const)("classifies %s", (_case, fields, kind) => {
  expect(classifyDispatch({ ...inline, ...fields })).toEqual([
    { rowId: null, at: null, kind, text: "inline" },
  ]);
});

it("classifies each queued row by its own provenance and identifies seen rows", () => {
  const rows = [
    { ...queued("typed", 10), content: [text("first"), text("second")] },
    { ...queued("tell", 11), initiator: "agent" as const, senderThreadId: "thr_sender", origin: "cli" as const },
    { ...queued("raven", 12), origin: "plugin" as const, originPluginId: "tavern" },
    queued("already-seen", 13),
  ];
  const ctx = { ...inline, initiator: "mixed", origin: "mixed", senderThreadId: "mixed", queuedMessages: rows } as const;
  expect(classifyDispatch(ctx, (id) => id === "already-seen")).toEqual([
    { rowId: "typed", at: 10, kind: "typed", text: "first\nsecond" },
    { rowId: "tell", at: 11, kind: "relayed", text: "tell" },
    { rowId: "raven", at: 12, kind: "plugin", text: "raven" },
    { rowId: "already-seen", at: 13, kind: "reattempt", text: "already-seen" },
  ]);
});

let db: Database;
let harness: ReturnType<typeof createFakePluginHost>["harness"];
let dispatch: ReturnType<typeof createDispatchHandler>;
let now: number;
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  const host = createFakePluginHost();
  harness = host.harness;
  db = openDatabase(host.bb.storage);
  createQuest(db, {
    kind: "quest", shortName: "sample", title: "Sample quest", mandate: "Done when checked",
    keeper: { name: "Wren", threadId: thread.id },
  }, 0);
  now = 100;
  const assistantText = observeAssistantText(host.bb, db, () => now);
  dispatch = createDispatchHandler(db, assistantText, () => now, (error) => { throw error; });
});
afterEach(() => harness.lifecycle.dispose());

it("stores the exact queued text, a trimmed digest and the preceding assistant text once", async () => {
  await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "exact draft" });
  now = 110;
  const row = queued("queue-typed", 105, " Yes, please  ");
  expect(dispatch({ ...inline, queuedMessages: [row] })).toEqual({ action: "proceed" });
  expect(readTypedMessage(db, thread.id, row.id, now)).toEqual({
    rowId: row.id, text: " Yes, please  ", digest: createHash("sha256").update("Yes, please").digest("hex"),
    at: 105, lastAssistantText: "exact draft",
  });
  await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "new answer" });
  now++;
  dispatch({ ...inline, queuedMessages: [{ ...row, content: [text("changed")] }] });
  expect(readTypedMessage(db, thread.id, row.id, now)?.text).toBe(" Yes, please  ");
  expect(readTypedMessage(db, "thr_other", row.id, now)).toBeUndefined();
});

it("keeps two identical messages distinct, and never upgrades a previously relayed row", () => {
  dispatch({ ...inline, queuedMessages: [{ ...queued("relayed", now, "same"), initiator: "agent", senderThreadId: "thr_sender" }] });
  dispatch({ ...inline, queuedMessages: [queued("relayed", now, "same"), queued("first", now, "same"), queued("second", now, "same")] });
  expect(readTypedMessage(db, thread.id, "relayed", now)).toBeUndefined();
  expect(readTypedMessage(db, thread.id, "first", now)?.rowId).toBe("first");
  expect(readTypedMessage(db, thread.id, "second", now)?.rowId).toBe("second");
});

it("never attaches an assistant reply newer than the queued message", async () => {
  await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "too new" });
  dispatch({ ...inline, queuedMessages: [queued("older", now - 1)] });
  expect(readTypedMessage(db, thread.id, "older", now)?.lastAssistantText).toBeNull();
});

it("never stores inline, relayed or unrelated messages as evidence", () => {
  dispatch(inline);
  dispatch({ ...inline, queuedMessages: [{ ...queued("cli", now), origin: "cli", initiator: "agent", senderThreadId: "thr_sender" }] });
  dispatch({ ...inline, thread: makeThreadResponse({ id: "thr_other" }), queuedMessages: [queued("unrelated", now)] });
  expect(db.prepare("SELECT row_id FROM typed_messages").all()).toEqual([]);
});

it("expires on read, prunes on write and never refreshes an expired queued row", () => {
  const row = queued("expired", now);
  dispatch({ ...inline, queuedMessages: [row] });
  now += DAY;
  expect(readTypedMessage(db, thread.id, row.id, now)).toBeUndefined();
  dispatch({ ...inline, queuedMessages: [row, queued("fresh", now)] });
  expect(db.prepare("SELECT row_id FROM typed_messages").all()).toEqual([{ row_id: "fresh" }]);
  expect(db.prepare("SELECT row_id FROM seen_dispatch_rows").all()).toEqual([{ row_id: "fresh" }]);
});

it("drops cached assistant text when an idle event has no root reply", async () => {
  await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "old" });
  await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: null });
  dispatch({ ...inline, queuedMessages: [queued("after-null", ++now)] });
  expect(readTypedMessage(db, thread.id, "after-null", now)?.lastAssistantText).toBeNull();
});

it("rolls back the row receipt when recording evidence fails", () => {
  db.exec("CREATE TRIGGER fail_typed BEFORE INSERT ON typed_messages BEGIN SELECT RAISE(ABORT, 'write failed'); END");
  const err = vi.fn();
  const handler = createDispatchHandler(db, () => null, () => now, err);
  expect(handler({ ...inline, queuedMessages: [queued("fail", now)] })).toEqual({ action: "proceed" });
  expect(err).toHaveBeenCalledWith(expect.objectContaining({ message: "write failed" }));
  expect(db.prepare("SELECT row_id FROM seen_dispatch_rows").all()).toEqual([]);
});
