import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TAVERN } from "../../src/plugin-id.ts";
import { createAsks } from "../../src/server/asks.ts";
import { createDispatchHandler } from "../../src/server/dispatch.ts";
import { insertAsk } from "../../src/store/asks.ts";
import { readTypedMessage } from "../../src/store/typed-messages.ts";
import { openDatabase } from "../../src/store/db.ts";
import { createQuest } from "../../src/store/quests.ts";
import { setQuestHold } from "../../src/store/pause.ts";
import { countOpenAsks } from "../../src/store/ledger.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";

const keeper = "thr_keeper";
const draft = {
  question: "Which fixture should I use?", why: "You own the baseline.",
  options: [{ label: "Alpha", detail: "Keep the original." }, { label: "Beta", detail: "Use the new one." }],
  recommendation: 1, meanwhile: "I will prepare both fixtures.",
};

function setup() {
  const host = createFakePluginHost();
  const db = openDatabase(host.bb.storage);
  const quest = createQuest(db, {
    kind: "quest", shortName: "fixture", title: "Fixture", mandate: "Give a choice", keeper: { threadId: keeper, name: "Ada" },
  }, 0);
  let now = 1000;
  return { host, db, quest, create: () => createAsks(db, () => {}, () => now), time: (at: number) => { now = at; } };
}

let f: ReturnType<typeof setup>;
beforeEach(() => { f = setup(); });
afterEach(() => f.host.harness.lifecycle.dispose());

it("answers a plain ask once, recording the option and note and giving their full text to the Keeper", async () => {
  const asks = f.create();
  const ask = asks.create(keeper, draft);
  expect(ask).toMatchObject({ asker: "Ada", version: 1, custom: "In my own words" });
  expect(countOpenAsks(f.db, f.quest.questId)).toBe(1);
  expect(asks.answer(ask.id, 1, { action: "option", option: 2, note: "Keep the old fixture for comparison." })).toMatchObject({
    status: "answered", answer: { by: "user", surface: "card", at: 1000, option: 2, text: "Beta", note: "Keep the old fixture for comparison." },
  });
  expect(() => asks.answer(ask.id, 1, { action: "words", text: "Second answer" })).toThrow(/Already answered.*Beta.*card/);
  expect(countOpenAsks(f.db, f.quest.questId)).toBe(0);
  const sent: string[] = [];
  const send = async (input: Parameters<typeof f.host.bb.sdk.threads.send>[0]) => {
    expect(input.threadId).toBe(keeper);
    sent.push(JSON.stringify(input.input));
    return {} as Awaited<ReturnType<typeof f.host.bb.sdk.threads.send>>;
  };
  await sweepOutbox(f.db, send, TAVERN, () => 1000);
  await sweepOutbox(f.db, send, TAVERN, () => 1000);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatch(/Beta.*Keep the old fixture for comparison/);
});

it("requires a latest version and leaves a receipt with the replacement and reason", () => {
  const asks = f.create();
  const ask = asks.create(keeper, draft);
  const next = asks.revise(keeper, ask.id, 1, "The baseline changed.", { ...draft, question: "Use Beta?" });
  expect(next.version).toBe(2);
  expect(asks.get(ask.id)).toMatchObject({ status: "withdrawn", withdrawnReason: "The baseline changed.", replacedBy: next.id });
  expect(() => asks.answer(ask.id, 1, { action: "option", option: 1 })).toThrow(/withdrawn.*The baseline changed/);
  expect(() => asks.answer(next.id, 1, { action: "option", option: 1 })).toThrow(/v2/);
  expect(() => asks.revise(keeper, next.id, 1, "Again", draft)).toThrow(/v2/);
  expect(countOpenAsks(f.db, f.quest.questId)).toBe(1);
  expect(() => asks.withdraw("thr_other", next.id, 2, "Invalid")).toThrow(/Keeper/);
});

it("requires one to three options, a valid recommendation, and nonempty own words", () => {
  const asks = f.create();
  for (const bad of [{ options: [] }, { options: Array(4).fill(draft.options[0]) }, { recommendation: 3 }]) {
    expect(() => asks.create(keeper, { ...draft, ...bad })).toThrow();
  }
  const ask = asks.create(keeper, draft);
  expect(() => asks.answer(ask.id, 1, { action: "words", text: "  " })).toThrow();
  expect(asks.get(ask.id)?.status).toBe("open");
});

it("accepts only a direct tagged reply, refuses a second reply, and never treats its words as act consent", () => {
  const asks = f.create();
  const ask = asks.create(keeper, draft);
  const dispatch = createDispatchHandler(f.db, () => null, () => 1010, (error) => { throw error; }, undefined, () => {}, asks.reply);
  const send = (id: string, senderThreadId: string | null, words: string) => {
    const message = `answer ${ask.id} v1 option 2: ${words}`;
    return dispatch(makeMessageDispatchHookContext({ thread: makeThreadResponse({ id: keeper }), queuedMessages: [
      makeQueueEntry({ id, threadId: keeper, createdAt: 1001, origin: "cli", originPluginId: null,
        initiator: senderThreadId ? "agent" : "user", senderThreadId, content: [{ type: "text", text: message, mentions: [] }] }),
    ] }));
  };
  expect(send("relay", "thr_relay", "Same words")).toEqual({ action: "proceed" });
  expect(asks.get(ask.id)?.status).toBe("open");
  expect(send("first", null, "Please post this comment on PR 123.")).toEqual({ action: "proceed" });
  expect(asks.get(ask.id)?.answer).toMatchObject({ surface: "thread", text: "Beta", note: "Please post this comment on PR 123." });
  expect(readTypedMessage(f.db, keeper, "first", 1010)).toBeUndefined();
  expect(send("first", null, "Please post this comment on PR 123.")).toEqual({ action: "proceed" });
  expect(send("second", null, "I changed my mind.")).toMatchObject({ action: "reject", message: expect.stringContaining("Already answered") });
  expect(f.db.prepare("SELECT count(*) AS n FROM outbox").get()).toEqual({ n: 0 });
});

it("refuses a timed default on a held act before inserting anything", () => {
  expect(() => insertAsk(f.db, {
    ...draft, questId: f.quest.questId, threadId: keeper, asker: "Ada", createdAt: 1000, version: 1,
    heldActId: "held", defaultAt: 2000,
  })).toThrow(/exact act cannot have a timed default/);
  expect(countOpenAsks(f.db, f.quest.questId)).toBe(0);
});

it("applies the timed default once after restart and voids it on answer, withdrawal or revision", async () => {
  const asks = f.create();
  const timed = { ...draft, defaultAt: 1100 };
  const due = asks.create(keeper, timed);
  const withdrawn = asks.create(keeper, timed);
  const answered = asks.create(keeper, timed);
  const revised = asks.create(keeper, timed);
  asks.withdraw(keeper, withdrawn.id, 1, "Not needed.");
  asks.answer(answered.id, 1, { action: "option", option: 2 });
  asks.revise(keeper, revised.id, 1, "Different question.", draft);
  const restarted = f.create();
  const sent: Parameters<typeof f.host.bb.sdk.threads.send>[0][] = [];
  const send = async (input: Parameters<typeof f.host.bb.sdk.threads.send>[0]) => {
    sent.push(input);
    return { ok: true, delivery: "sent", messageSequence: 1 } as const;
  };
  const sweep = () => sweepOutbox(f.db, send, TAVERN, () => 1100);
  f.time(1099);
  restarted.sweepDefaults();
  expect(restarted.get(due.id)?.status).toBe("open");
  f.time(1100);
  setQuestHold(f.db, f.quest.questId, true);
  restarted.sweepDefaults();
  expect(restarted.get(due.id)?.status).toBe("open");
  setQuestHold(f.db, f.quest.questId, false);
  restarted.sweepDefaults();
  restarted.sweepDefaults();
  await sweep();
  await sweep();
  expect(restarted.get(due.id)?.answer).toMatchObject({ by: "default", surface: "timer", option: 1, text: "Alpha" });
  expect(restarted.get(withdrawn.id)?.answer).toBeNull();
  expect(restarted.get(answered.id)?.answer?.option).toBe(2);
  expect(restarted.get(revised.id)?.answer).toBeNull();
  expect(sent).toHaveLength(1);
  expect(sent[0].input).toMatchObject([
    { text: expect.stringContaining("Beta"), visibility: "agent-only" },
    { text: expect.stringContaining("Alpha"), visibility: "agent-only" },
  ]);
});
