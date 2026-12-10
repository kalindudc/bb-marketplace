import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import type { AskView } from "../../src/core/ask.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { readHistory } from "../../src/store/history.ts";
import { setQuestHold } from "../../src/store/pause.ts";
import { createQuest, readQuest } from "../../src/store/quests.ts";
import { applyWorkFact } from "../../src/store/work.ts";

const homeThread = "thr_home";
const drop = { drop: true, summary: "Remove old tests" };

function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, sdk: { threads: {
    send: async () => ({ delivery: "queued" }),
    get: async ({ threadId }) => makeThreadResponse({ id: threadId,
      status: threadId === "thr_busy" ? "active" : "idle", runtime: { displayStatus: threadId === "thr_busy" ? "active" : "idle" },
      archivedAt: threadId.startsWith("thr_archived") ? 1 : null }),
    stop: async () => ({ stopped: true }),
    experimental_listCascade: async ({ threadIds }) => ({ threads: threadIds.map(threadId => ({ threadId, cascadeThreadIds: [] })) }),
    experimental_listDescendants: async ({ threadIds }) => ({ threads: threadIds.map(threadId => ({ threadId, descendantIds: [] })) }),
    archive: async ({ threadId }) => ({ ok: true, archivedThreadIds: [threadId] }),
  } } });
  const db = registerTavern(bb, TAVERN);
  const quest = (name: string, threadId: string, kind: "quest" | "home" | "outpost" = "quest") => createQuest(db, {
    name, kind, title: name, shortName: name.toLowerCase(), mandate: "Test", keeper: { name, threadId },
  }, 0).questId;
  const home = quest("Home", homeThread, "home");
  const state = (id: ReturnType<typeof quest>) => readQuest(db, id)!.state;
  const call = (name: string, params: object, threadId = homeThread) => harness.behavior.callAgentTool(`tavern_${name}`, params, { threadId });
  const cards = () => harness.behavior.callRpc("ask.list", { questId: home }) as Promise<AskView[]>;
  const answer = ({ id, version }: AskView, option: number) => harness.behavior.callRpc("ask.answer", { id, version, answer: { action: "option", option } });
  const wake = (kind: string) => db.prepare<[string, string], string>("SELECT payload FROM outbox WHERE quest_id = ? AND kind = ? ORDER BY rowid").pluck().all(home, kind);
  const worker = (id: string, threadId: string, rule: string | null = null) => db.prepare(`INSERT INTO workers
    (thread_id, quest_id, job, name, model_family, state, placement_rule) VALUES (?, ?, 'smith', 'Ash', 'test', 'active', ?)`).run(threadId, id, rule);
  const workerState = (threadId: string) => db.prepare("SELECT state FROM workers WHERE thread_id = ?").pluck().get(threadId);
  const sweep = async () => {
    const ctrl = new AbortController();
    const running = harness.inspection.registrations.services.find(({ name }) => name === "outbox")!.start(ctrl.signal);
    await vi.advanceTimersByTimeAsync(0);
    ctrl.abort();
    await running;
  };
  return { db, quest, home, state, call, cards, answer, wake, worker, workerState, sweep, harness };
}

async function fixture(run: (f: ReturnType<typeof setup>) => Promise<void>) {
  vi.useFakeTimers();
  const f = setup();
  try { await run(f); } finally { await f.harness.lifecycle.dispose(); vi.useRealTimers(); }
}

it("drops an archived Keeper's quest only after the user answers Home and releases its workers normally", () => fixture(async f => {
  const target = f.quest("Old test", "thr_archived");
  for (const state of ["held", "pending"]) f.db.prepare(
    "INSERT INTO outbox (id, quest_id, kind, payload, not_before, state) VALUES (?, ?, 'tell', ?, ?, ?)",
  ).run(`before-drop-${state}`, target, state, Date.now() + 60_000, state);
  f.worker(target, "thr_smith");
  expect(await f.call("close", { ...drop, questIds: [target] })).toContain("::tavern-ask");
  const [card] = await f.cards();
  expect(card).toMatchObject({ question: "Drop this quest?", threadId: homeThread, recommendation: 2 });
  expect(card.why).toContain("Old test (Keeper archived)");
  await f.sweep();
  expect(f.state(target)).toBe("open");
  expect(f.workerState("thr_smith")).toBe("active");
  await f.answer(card, 1);
  expect(f.wake("answer")).toEqual([expect.stringContaining("Answer to “Drop this quest?”: Drop")]);
  await f.sweep();
  expect(f.state(target)).toBe("closed");
  expect(f.db.prepare("SELECT state FROM outbox WHERE id LIKE 'before-drop-%' ORDER BY id").pluck().all())
    .toEqual(["cancelled", "cancelled"]);
  expect(f.workerState("thr_smith")).toBe("released");
  expect(f.harness.inspection.sdk.callsTo("threads.stop")).toContainEqual([{ threadId: "thr_smith" }]);
  expect(f.wake("quest-closed")).toEqual([expect.stringContaining("Old test")]);
  expect(readHistory(f.db, target, 5)).toContainEqual(expect.objectContaining({ kind: "quest-closed", detail: expect.objectContaining({
    dropped: true, reason: "dropped by the home Keeper at the user's answer", approval: expect.objectContaining({ askId: card.id }),
  }) }));
}));

it("uses one card for a batch and leaves only the unsafe quest open, reporting its failure to Home", () => fixture(async f => {
  const busy = f.quest("Busy test", "thr_archived_busy");
  const paused = f.quest("Paused test", "thr_paused");
  f.worker(busy, "thr_busy", "fixture");
  setQuestHold(f.db, paused, true);
  await f.call("close", { ...drop, questIds: [busy, paused] });
  const cards = await f.cards();
  expect(cards).toHaveLength(1);
  const [card] = cards;
  expect(card.question).toBe("Drop 2 quests?");
  expect(card.why).toContain("Busy test (Keeper archived)");
  expect(card.why).toContain("Paused test (Paused)");
  await f.answer(card, 1);
  await f.sweep();
  await f.sweep();
  expect([f.state(busy), f.state(paused), f.workerState("thr_busy")]).toEqual(["open", "closed", "active"]);
  expect(f.wake("quest-closed")).toEqual([expect.stringMatching(/Dropped 1 quest.*Paused test[\s\S]*Busy test.*still running/)]);
  expect(await f.harness.behavior.callRpc("ask.get", { id: card.id })).toMatchObject({ effectFailure: expect.stringContaining("Busy test") });
  expect(f.harness.inspection.sdk.callsTo("threads.send")).toEqual([[expect.objectContaining({ threadId: homeThread,
    input: [expect.objectContaining({ text: expect.stringContaining("Answer to"), visibility: "agent-only" }),
      expect.objectContaining({ text: expect.stringMatching(/Busy test.*still running/), visibility: "agent-only" })],
  })]]);
}));

it("sends the answer and the outcome of three drops as one hidden message to Home", () => fixture(async f => {
  const targets = ["One", "Two", "Three"].map((title, i) => f.quest(title, `thr_archived_${i}`));
  await f.call("close", { ...drop, questIds: targets });
  const [card] = await f.cards();
  await f.answer(card, 1);
  const effectId = "ask-effect:" + card.id;
  f.db.prepare("UPDATE outbox SET not_before = ? WHERE id = ?").run(Date.now() + 60_000, effectId);
  await f.sweep();
  expect(f.harness.inspection.sdk.callsTo("threads.send")).toEqual([]);
  f.db.prepare("UPDATE outbox SET not_before = ? WHERE id = ?").run(Date.now(), effectId);
  await f.sweep();
  expect(targets.map(f.state)).toEqual(["closed", "closed", "closed"]);
  expect(f.wake("quest-closed")).toEqual([expect.stringMatching(/^Dropped 3 quests on card “Drop 3 quests\?”/)]);
  const sends = f.harness.inspection.sdk.callsTo("threads.send");
  expect(sends).toHaveLength(1);
  const [send] = sends[0] as [Parameters<ReturnType<typeof createFakePluginHost>["bb"]["sdk"]["threads"]["send"]>[0]];
  expect(send).toMatchObject({ threadId: homeThread, mode: "steer-if-active" });
  expect(send.input).toHaveLength(2);
  const body = send.input.map(block => {
    expect(block.visibility).toBe("agent-only");
    return block.type === "text" ? block.text : "";
  }).join("\n");
  expect(body).toContain("Answer to “Drop 3 quests?”: Drop");
  expect(body).toMatch(/Dropped 3 quests[\s\S]*One[\s\S]*Two[\s\S]*Three/);
  expect(body.match(/Remove old tests/g)).toHaveLength(1);
}));

it("keeps disjoint proposals open and reuses the same card for an unchanged selection", () => fixture(async f => {
  const first = f.quest("First test", "thr_archived_first");
  const second = f.quest("Second test", "thr_other");
  f.db.prepare("INSERT INTO thread_failures (thread_id, quest_id, observed_at, token, final) VALUES ('thr_other', ?, 0, 'test', 1)").run(second);
  const request = (questId: string) => f.call("close", { ...drop, questIds: [questId] });
  const directive = await request(first);
  await request(second);
  expect(await request(first)).toBe(directive);
  expect(await f.cards()).toMatchObject([{ why: expect.stringContaining("First test (Keeper archived)") },
    { why: expect.stringContaining("Second test (Keeper failed)") }]);
}));

it("does not apply a Home closure to a quest already closed on a different decision", () => fixture(async f => {
  const target = f.quest("Old test", "thr_archived");
  await f.call("close", { ...drop, questIds: [target] });
  const [card] = await f.cards();
  await f.harness.behavior.callRpc("quest.close", { questId: target, summary: "Closed directly", notDone: "None", doneWhen: [] });
  await f.answer(card, 1);
  await f.sweep();
  expect(f.state(target)).toBe("closed");
  expect(f.wake("quest-closed")).toEqual([expect.stringContaining("Closed directly"), expect.stringMatching(/Old test.*stale/i)]);
}));

it("leaves quests open on decline and wakes Home with the answer", () => fixture(async f => {
  const target = f.quest("Old test", "thr_archived");
  await f.call("close", { ...drop, questIds: [target] });
  const [card] = await f.cards();
  await f.answer(card, 2);
  await f.sweep();
  expect(f.state(target)).toBe("open");
  expect(f.wake("answer")).toEqual([expect.stringContaining("Keep open")]);
  expect(f.wake("quest-closed")).toEqual([]);
}));

it("refuses cross-quest close by a quest Keeper and any close by a worker", () => fixture(async f => {
  const target = f.quest("Old test", "thr_archived");
  const own = f.quest("Other", "thr_keeper");
  f.worker(own, "thr_smith");
  const claims = { ...drop, doneWhen: [], notDone: "No changes" };
  await expect(f.call("close", { ...claims, questIds: [target] }, "thr_keeper")).rejects.toThrow(/home Keeper/);
  for (const params of [claims, { ...claims, questIds: [target] }]) {
    await expect(f.call("close", params, "thr_smith")).rejects.toThrow(/current Keeper/);
  }
  expect(await f.cards()).toEqual([]);
}));

it("does not turn retirement into a bulk drop for outposts", () => fixture(async f => {
  const target = f.quest("Watch", "thr_watch", "outpost");
  await expect(f.call("close", { ...drop, questIds: [target] })).rejects.toThrow(/retire/i);
  expect(await f.cards()).toEqual([]);
}));

it("shows each quest's verified or missing evidence and skips a close whose evidence is now stale", () => fixture(async f => {
  const shipped = f.quest("Shipped test", "thr_shipped");
  const unchecked = f.quest("Unchecked test", "thr_unchecked");
  for (const [thread, text] of [["thr_shipped", "Ship confirmed"], ["thr_unchecked", "Check still needed."]]) {
    await f.call("plan", { basedOn: 0, section: "doneWhen", id: "ship", text }, thread);
  }
  await f.call("work", { action: "plan", items: [{ id: "W1", title: "Ship", track: "A" }] }, "thr_shipped");
  await f.call("work", { action: "back", id: "ship", value: "W1" }, "thr_shipped");
  applyWorkFact(f.db, shipped, "W1", "merged", Date.now(), null);
  await f.call("close", { summary: "Finish these tests", notDone: "One piece is still unverified", questIds: [shipped, unchecked] });
  const [card] = await f.cards();
  expect(card).toMatchObject({ question: "Close 2 quests?", recommendation: 2 });
  expect(card.why).toContain("Ship confirmed: met, Ship merged.");
  expect(card.why).toContain("Check still needed: not met.");
  expect(card.why).not.toContain(".:");
  applyWorkFact(f.db, shipped, "W1", "reverted", Date.now(), null);
  await f.answer(card, 1);
  await f.sweep();
  expect([f.state(shipped), f.state(unchecked)]).toEqual(["open", "closed"]);
  expect(f.wake("quest-closed")).toEqual([expect.stringMatching(/Closed 1 quest.*Unchecked test[\s\S]*Shipped test.*stale/i)]);
}));
