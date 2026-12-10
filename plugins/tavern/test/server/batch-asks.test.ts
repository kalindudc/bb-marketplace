import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { insertAsk } from "../../src/store/asks.ts";
import { createQuest } from "../../src/store/quests.ts";
import { beginSetup } from "../../src/store/setup.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { enqueueWake } from "../../src/store/outbox.ts";
import { deliverSetupAnswers } from "../../src/server/setup-answers.ts";

const keeper = "thr_keeper", worker = "thr_worker", setup = "thr_setup";
const questions = [
  { header: "Forge", question: "Which forge?", options: [{ label: "Built in", detail: "Use a built-in adapter." }, { label: "Command", detail: "Use a command." }], recommendation: 1 },
  { header: "Notes", question: "Where should notes go?", why: "Keep the findings.", options: [{ label: "Files", detail: "Use Markdown files." }], recommendation: 1 },
  { header: "Alerts", question: "What should Tavern announce?", options: [{ label: "Only asks", detail: "Keep it quiet." }], recommendation: 1 },
];
const batch = { action: "batch", answers: [{ action: "option", option: 2 }, { action: "words", text: "My own folder." }, { action: "skip" }] };

async function fixture(run: (host: ReturnType<typeof createFakePluginHost>, db: ReturnType<typeof registerTavern>) => Promise<void>) {
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId, experimental_callHostRpc: async () => null });
  try {
    const db = registerTavern(host.bb, TAVERN);
    const quest = createQuest(db, { kind: "quest", shortName: "Test", title: "Fixture quest", mandate: "Check", keeper: { name: "Elm", threadId: keeper } }, 1);
    insertWorker(db, { questId: quest.questId, threadId: worker, job: "smith", name: "Cedar", family: "test", brief: "Check" });
    await run(host, db);
  } finally { await host.harness.lifecycle.dispose(); }
}

it("validates the shape, recommendation, question count, and aggregate UTF-8 budget", () => fixture(async ({ harness }) => {
  const ask = (questions: unknown) => harness.behavior.callAgentTool("tavern_ask", { action: "ask", questions }, { threadId: keeper });
  await expect(ask([])).rejects.toThrow();
  await expect(ask([{ ...questions[0], header: "A header that is too long" }])).rejects.toThrow();
  await expect(ask([{ ...questions[0], recommendation: 3 }])).rejects.toThrow(/recommend/i);
  await harness.behavior.runCli(["settings", "set", "questionsPerAsk=2"]);
  await expect(ask(questions)).rejects.toThrow(/2 questions/);
  await harness.behavior.runCli(["settings", "set", "askTextBytes=100"]);
  const large = { ...questions[1], question: "é".repeat(27) };
  await expect(ask([large, { ...large, header: "Memory" }])).rejects.toThrow(/100 bytes/);
  await expect(ask([questions[1]])).resolves.toContain("::tavern-ask");
}));

it("refuses a new worker ask but delivers a question report to its Keeper", () => fixture(async ({ harness }, db) => {
  await expect(harness.behavior.callAgentTool("tavern_ask", { action: "ask", questions }, { threadId: worker })).rejects.toThrow(/Keeper/);
  expect(await harness.behavior.callRpc("ask.list", {})).toEqual([]);
  const summary = "Which sample should I check next?";
  await harness.behavior.callAgentTool("tavern_report", { status: "question", summary }, { threadId: worker });
  const send = vi.fn(async () => ({ ok: true, delivery: "sent", messageSequence: 1 } as const));
  await sweepOutbox(db, send, TAVERN, () => Date.now() + 1_000_000);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    threadId: keeper, mode: "steer-if-active",
    input: [expect.objectContaining({ visibility: "agent-only", text: expect.stringContaining(summary) })],
  }));
}));

it("still sends one full answer to a worker with a pending batch from an older version", () => fixture(async ({ harness }, db) => {
  const questId = db.prepare("SELECT quest_id FROM workers WHERE thread_id = ?").pluck().get(worker) as never;
  insertAsk(db, { questId, threadId: worker, asker: "Cedar", createdAt: 1, version: 1, heldActId: null, defaultAt: null,
    question: "Questions: Forge, Notes, Alerts", why: "", meanwhile: "", options: [], recommendation: null, questions });
  const [ask] = await harness.behavior.callRpc("ask.list", {}) as { id: string; version: number }[];
  await expect(harness.behavior.callRpc("ask.answer", { ...askInput(ask), answer: { action: "option", option: 1 } })).rejects.toThrow(/every question/i);
  await expect(harness.behavior.callRpc("ask.answer", { ...askInput(ask), answer: { ...batch, answers: batch.answers.slice(0, 2) } })).rejects.toThrow(/every question/i);
  const receipt = await harness.behavior.callRpc("ask.answer", { ...askInput(ask), answer: batch });
  expect(receipt).toMatchObject({ status: "answered", answer: { batch: [
    { header: "Forge", question: "Which forge?", answer: "Command" },
    { header: "Notes", answer: "In your own words: My own folder." }, { header: "Alerts", answer: "Skipped" },
  ] } });
  await expect(harness.behavior.callRpc("ask.answer", { ...askInput(ask), answer: batch })).rejects.toThrow(/already answered/i);
  expect(db.prepare("SELECT count(*) FROM history WHERE kind = 'ask-answered'").pluck().get()).toBe(1);
  const send = vi.fn(async () => ({ ok: true, delivery: "sent", messageSequence: 1 } as const));
  await sweepOutbox(db, send, TAVERN, Date.now, undefined, undefined, 256);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ threadId: worker, input: [expect.objectContaining({ text: expect.stringContaining("Alerts: What should Tavern announce?\nSkipped") })] }));
}));

it("never clips a batch answer when other updates for the requesting Keeper are due", () => fixture(async ({ harness }, db) => {
  await harness.behavior.callAgentTool("tavern_ask", { action: "ask", questions }, { threadId: keeper });
  const [ask] = await harness.behavior.callRpc("ask.list", {}) as { id: string; version: number }[];
  const questId = db.prepare("SELECT quest_id FROM workers WHERE thread_id = ?").pluck().get(worker) as never;
  enqueueWake(db, { id: "before", questId, kind: "tell", event: "Earlier update" }, 1);
  await harness.behavior.callRpc("ask.answer", { ...askInput(ask), answer: batch });
  enqueueWake(db, { id: "after", questId, kind: "tell", event: "Later update" }, Date.now());
  const send = vi.fn(async (_input: { input: { text: string }[] }) => ({ ok: true, delivery: "sent", messageSequence: 1 } as const));
  await sweepOutbox(db, send as never, TAVERN, Date.now, undefined, undefined, 256);
  const texts = send.mock.calls.map(([{ input }]) => input.map(({ text }) => text).join("\n\n"));
  const all = texts.join("\n\n");
  for (const part of ["Forge: Which forge?", "In your own words: My own folder.", "Alerts: What should Tavern announce?\nSkipped", "Earlier update", "Later update"]) {
    expect(all.split(part)).toHaveLength(2);
  }
}));

it("records only exact, complete, unambiguous typed replies in the requesting thread", () => fixture(async ({ harness }) => {
  const open = () => harness.behavior.callAgentTool("tavern_ask", { action: "ask", questions }, { threadId: keeper });
  await open();
  const [ask] = await harness.behavior.callRpc("ask.list", {}) as { id: string; version: number }[];
  const dispatch = harness.inspection.registrations.hooks["message.dispatch"]!;
  let sequence = 0;
  const tell = (text: string, threadId = keeper, initiator: "user" | "agent" = "user") => dispatch(makeMessageDispatchHookContext({
    thread: makeThreadResponse({ id: threadId }), attempt: "start-turn",
    queuedMessages: [makeQueueEntry({ id: `reply-${++sequence}`, threadId, initiator, senderThreadId: null, origin: null, originPluginId: null, createdAt: Date.now(), content: [{ type: "text", text, mentions: [] }] })],
  }));
  for (const text of ["Try 1A 2A 3 skip", "1A 2A", "1A 2C 3 skip", "1A 2A 2 skip"]) await tell(text);
  await tell("1A 2A 3 skip", worker);
  await tell("1A 2A 3 skip", keeper, "agent");
  expect(await harness.behavior.callRpc("ask.get", { id: ask.id })).toMatchObject({ status: "open" });
  await open();
  await tell("1A 2A 3 skip");
  expect(await harness.behavior.callRpc("ask.get", { id: ask.id })).toMatchObject({ status: "open" });
  await tell(`answer ${ask.id} v1: 1A 2A 3 skip`);
  expect(await harness.behavior.callRpc("ask.get", { id: ask.id })).toMatchObject({ status: "answered", answer: { surface: "thread" } });
  await tell("1A 2A 3 skip");
  expect(await harness.behavior.callRpc("ask.list", {})).toEqual([]);
}));

function askInput({ id, version }: { id: string; version: number }) { return { id, version }; }

it("lets only the setup interview open a setup card and delivers its full outcome back to that interview", () => fixture(async ({ harness }, db) => {
  beginSetup(db, setup, Date.now());
  harness.sdk.stub("threads.get", async () => makeThreadResponse({ id: setup, environmentId: null }));
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_fixture" }) as never);
  harness.sdk.stub("files.read", async () => ({ contentEncoding: "utf8", content: JSON.stringify({ questions }) }) as never);
  const open = (threadId: string) => harness.behavior.runCli(["setup", "ask", "--file", "/tmp/setup.json"], { threadId });
  expect(await open("thr_unrelated")).toMatchObject({ exitCode: 1 });
  expect(await open(setup)).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("::tavern-ask") });
  const [ask] = await harness.behavior.callRpc("ask.list", {}) as { id: string; version: number }[];
  expect(await harness.behavior.callRpc("thread.decisions", { threadId: setup })).toMatchObject([{ kind: "ask", item: { id: ask.id, status: "open" } }]);
  await expect(harness.behavior.callRpc("ask.answer", { ...askInput(ask), answer: batch }, { experimental_caller: { kind: "plugin", pluginId: "other" } })).rejects.toThrow(/client/);
  expect(await harness.behavior.callRpc("ask.answer", { ...askInput(ask), answer: batch })).toMatchObject({ status: "answered" });
  const send = vi.fn(async () => ({ ok: true, delivery: "sent", messageSequence: 1 } as const));
  await deliverSetupAnswers(db, send);
  await deliverSetupAnswers(db, send);
  expect(send).toHaveBeenCalledExactlyOnceWith({ threadId: setup, mode: "steer-if-active", input: [expect.objectContaining({
    visibility: "agent-only", text: expect.stringContaining("Alerts: What should Tavern announce?\nSkipped"),
  })] });
}));
