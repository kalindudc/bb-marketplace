import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createAsks } from "../../src/server/asks.ts";
import { createDispatchHandler } from "../../src/server/dispatch.ts";
import { createForgePoller } from "../../src/server/forges/poller.ts";
import { readAsk } from "../../src/store/asks.ts";
import { readDelivery } from "../../src/store/outbox.ts";
import { createQuest } from "../../src/store/quests.ts";
import { replaceKeeper } from "../../src/store/slots.ts";
import { insertWorker } from "../../src/store/workers.ts";

const keeper = "thr_keeper";
const worker = "thr_worker";
const descendant = "thr_descendant";
const title = "spend-test";
const client = { experimental_caller: { kind: "client" as const } };
const otherPlugin = { experimental_caller: { kind: "plugin" as const, pluginId: "fixture" } };
const stop = new AbortController().signal;
const disposers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fixture() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  disposers.push(() => harness.lifecycle.dispose());
  const received: string[] = [];
  harness.sdk.stub("threads.get", async ({ threadId }) => makeThreadResponse({ id: threadId }));
  harness.sdk.stub("threads.queuedMessages.list", async () => []);
  harness.sdk.stub("threads.send", async ({ input }) => { received.push(JSON.stringify(input)); return {}; });
  const db = registerTavern(bb, TAVERN);
  const { questId } = createQuest(db, { kind: "quest", title, name: title, shortName: title, mandate: "Spend fixture",
    keeper: { name: "Wren", threadId: keeper } }, Date.now());
  insertWorker(db, { questId, threadId: worker, job: "ranger", name: "Elm", family: "test", brief: "Read" });
  const cli = (args: string[], threadId?: string) => harness.behavior.runCli(args, { threadId });
  const rpc = harness.behavior.callRpc;
  const tool = (role: string, name: string, input: object) => harness.behavior.callAgentTool(`tavern_${name}`, input, { threadId: role, signal: stop });
  const set = (usd: string, threadId?: string) => cli(["quest", "cap", questId, usd], threadId);
  const view = () => rpc("quest.view", { questId }, client);
  const costs = new Map<string, number | null>([[keeper, .5], [worker, .25], [descendant, .125]]);
  const prices = vi.fn(async ({ pluginId, method, input }: { pluginId: string; method: string; input: { threadIds: string[] } }) => {
    expect({ pluginId, method }).toEqual({ pluginId: "burn", method: "costs" });
    return { threads: input.threadIds.map(threadId => ({ threadId, cost: costs.has(threadId) ? costs.get(threadId) : 0, familyCost: 49 })) };
  });
  const recordDescendant = (id: string) => db.prepare("INSERT INTO guard_descendants VALUES (?, ?, ?)").run(id, questId, worker);
  const asks = () => rpc("ask.list", { questId }, client) as Promise<{ id: string; version: number; question: string; options: { label: string }[] }[]>;
  const report = () => tool(worker, "report", { status: "done", summary: "The report is waiting." });
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return { harness, db, questId, cli, rpc, tool, set, view, costs, prices, recordDescendant, asks, report, received, advance,
    source: () => harness.sdk.stub("plugins.callRpc", prices) };
}

it("sums own costs once for current/former keepers, workers and descendants in batches of 200 and caches for 60 seconds", async () => {
  const f = fixture();
  f.source();
  f.recordDescendant(descendant);
  f.recordDescendant(worker);
  for (let n = 0; n < 199; n++) f.recordDescendant(`thr_child${n}`);
  replaceKeeper(f.db, f.questId, 1, "thr_next", "New Keeper", Date.now());
  f.costs.set("thr_next", .125);
  const views = await Promise.all([f.view(), f.view()]);
  for (const view of views) expect(view).toMatchObject({ spend: { usd: 1, cap: 0, held: false } });
  expect(f.prices.mock.calls.map(([{ input }]) => input.threadIds.length)).toEqual([200, 3]);
  f.costs.set(worker, .5);
  await f.advance(59_999);
  expect(await f.view()).toMatchObject({ spend: { usd: 1 } });
  expect(f.prices).toHaveBeenCalledTimes(2);
  await f.advance(1);
  expect(await f.view()).toMatchObject({ spend: { usd: 1.25 } });
  expect(f.prices).toHaveBeenCalledTimes(4);
});

it("reports missing, refusing and incomplete sources as unknown and never enforces a cap on that reading", async () => {
  const f = fixture();
  expect((await f.set("1")).exitCode).toBe(0);
  const unknown = async () => {
    expect(await f.view()).toMatchObject({ spend: { usd: null, held: false, line: "spend unknown; cap not enforced" } });
    expect((await f.cli(["status", "--quest", f.questId])).stdout).toContain("spend unknown; cap not enforced");
    expect(await f.asks()).toEqual([]);
  };
  await unknown();
  f.source();
  f.prices.mockRejectedValueOnce(new Error("fixture source refused"));
  await f.advance(60_000);
  await unknown();
  f.prices.mockResolvedValueOnce({ threads: [] });
  await f.advance(60_000);
  await unknown();
  f.costs.set(worker, Number.POSITIVE_INFINITY);
  await f.advance(60_000);
  await unknown();
});

it("counts an unreported worker as zero and keeps the existing hold and ask", async () => {
  const f = fixture();
  f.source();
  f.costs.set(keeper, 5);
  f.costs.set(worker, 0);
  expect((await f.set("1")).exitCode).toBe(0);
  const [ask] = await f.asks();
  expect(ask).toBeDefined();
  const running = f.harness.behavior.runService("outbox");
  try {
    f.costs.set(worker, null);
    await f.advance(65_000);
    expect(await f.view()).toMatchObject({ spend: { usd: 5, cap: 1, held: true } });
    expect(await f.asks()).toEqual([ask]);
  } finally {
    running.controller.abort();
    await running.done;
  }
});

it("refuses a Keeper's cost source change without disturbing its hold or ask", async () => {
  const f = fixture();
  f.source();
  expect((await f.set(".5")).exitCode).toBe(0);
  const [ask] = await f.asks();
  const result = await f.cli(["settings", "set", "costSourcePlugin=nothing-here"], keeper);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("Only you can change the cost source plugin");
  await f.advance(60_000);
  expect(await f.view()).toMatchObject({ spend: { usd: .75, cap: .5, held: true } });
  expect(await f.asks()).toEqual([ask]);
  expect((await f.cli(["settings", "set", "costSourcePlugin=nothing-here"])).exitCode).toBe(0);
});

it("holds automatic wakes, ticks and hires, records reports, keeps one ask, layers pause, and releases for your choice", async () => {
  const f = fixture();
  f.source();
  f.costs.set(keeper, .75);
  expect((await f.set("1")).exitCode).toBe(0);
  await f.tool(keeper, "wake", { action: "schedule", everyMinutes: 15, count: 1,
    until: new Date(Date.now() + 60 * 60_000).toISOString(), note: "A tick" });
  await f.report();
  const running = f.harness.behavior.runService("outbox");
  await f.advance(15 * 60_000);
  const [ask] = await f.asks();
  expect(await f.asks()).toEqual([ask]);
  expect(ask).toMatchObject({ question: `${title} reached its $1 cap`, hasEffect: true, options: [{ label: "Raise to $2" }, { label: "Keep it stopped" }] });
  const pending = f.db.prepare<[], string>("SELECT id FROM outbox WHERE kind = 'report'").pluck().get()!;
  expect(readDelivery(f.db, pending)?.state).toBe("pending");
  expect(f.db.prepare("SELECT kind FROM history WHERE kind = 'worker-report'").pluck().get()).toBe("worker-report");
  expect(f.db.prepare("SELECT id FROM outbox WHERE kind = 'wake'").get()).toBeUndefined();
  expect(f.received).toEqual([]);
  const url = "https://github.com/example/app/pull/1";
  f.db.prepare(`INSERT INTO work_items (quest_id,id,kind,title,track,state,forge,url,updated_at)
    VALUES (?, 'W1', 'pr', 'Review', 'main', 'in-review', 'github', ?, ?)`).run(f.questId, url, Date.now());
  await createForgePoller(f.db, {
    watch: async () => ({ cursor: "from-source", viewer: "self", events: [{ kind: "review", id: "review-1",
      v: 1, actor: "reviewer", change: url, at: new Date().toISOString(), state: "changes-requested", body: "Please check." }] }),
    deploys: async () => ({ events: [], cursor: "", viewer: "self" }),
    runner: () => async () => undefined,
  }, defaultSettings).poll();
  expect(f.db.prepare("SELECT kind FROM forge_events").pluck().get()).toBe("changes-requested");
  expect(f.db.prepare("SELECT state FROM outbox WHERE kind = 'forge'").pluck().get()).toBe("pending");
  await expect(f.tool(keeper, "hire", { job: "ranger", brief: "Read" })).rejects.toThrow(/spend cap/i);
  expect(f.harness.inspection.sdk.callsTo("threads.spawn")).toEqual([]);
  expect(f.harness.inspection.sdk.callsTo("threads.stop")).toEqual([]);
  expect((await f.set("9", keeper)).exitCode).not.toBe(0);
  expect((await f.cli(["settings", "set", "spendCapPerQuestUsd=9"], keeper)).exitCode).not.toBe(0);
  const answer = (choice: object, caller = client as typeof client | typeof otherPlugin) => f.rpc("ask.answer", { id: ask.id, version: ask.version, answer: choice }, caller);
  await expect(answer({ action: "option", option: 1 }, otherPlugin)).rejects.toThrow(/client/);
  await expect(f.tool(keeper, "ask", { action: "withdraw", id: ask.id, version: ask.version, reason: "Ignored" })).rejects.toThrow(/only the user/i);
  const dispatch = createDispatchHandler(f.db, () => null, Date.now, error => { throw error; }, undefined, undefined, createAsks(f.db, () => {}).reply);
  const tell = (id: string, text: string, fromAgent = false) => dispatch(makeMessageDispatchHookContext({
    thread: makeThreadResponse({ id: keeper }), queuedMessages: [makeQueueEntry({ id, threadId: keeper,
      initiator: fromAgent ? "agent" : "user", senderThreadId: fromAgent ? worker : null, origin: null, originPluginId: null,
      createdAt: Date.now(), content: [{ type: "text", text, mentions: [] }] })],
  }));
  expect(tell("loose", "raise it")).toEqual({ action: "proceed" });
  expect(tell("relayed", `answer ${ask.id} v${ask.version}: Raise to $2`, true)).toEqual({ action: "proceed" });
  expect(tell("not-a-choice", `answer ${ask.id} v${ask.version}: raise it`)).toMatchObject({ action: "reject" });
  await expect(answer({ action: "words", text: "raise it" })).rejects.toThrow(/exact option label/);
  expect(readAsk(f.db, ask.id)?.answer).toBeNull();
  await f.cli(["pause"]);
  await f.cli(["resume"]);
  await f.advance(5_000);
  expect(f.received).toEqual([]);
  await f.cli(["pause"]);
  await answer({ action: "option", option: 1 });
  await f.advance(5_000);
  expect(f.received).toEqual([]);
  expect(await f.view()).toMatchObject({ spend: { usd: 1, cap: 2, held: false } });
  await f.cli(["resume"]);
  await f.advance(10_000);
  expect(readDelivery(f.db, pending)?.state).toBe("sent");
  expect(f.received.join()).toContain("The report is waiting.");
  expect(await f.asks()).toEqual([]);
  running.controller.abort();
  await running.done;
});

it("keeps the quest stopped after a decline without repeating the spend ask", async () => {
  const f = fixture();
  f.source();
  f.costs.set(keeper, 1);
  expect((await f.set("1")).exitCode).toBe(0);
  expect(await f.view()).toMatchObject({ spend: { held: true } });
  const [ask] = await f.asks();
  await f.rpc("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option: 2 } }, client);
  await f.advance(60_000);
  expect(await f.view()).toMatchObject({ spend: { held: true } });
  expect(await f.asks()).toEqual([]);
  expect((await f.set("0")).exitCode).toBe(0);
  expect(await f.view()).toMatchObject({ spend: { held: false, cap: 0 } });
});

it("clears a stale inherited ask when you change the default, and fails open if the source stops reporting", async () => {
  const f = fixture();
  f.source();
  f.costs.set(keeper, 1);
  const setDefault = (cap: number) => f.cli(["settings", "set", `spendCapPerQuestUsd=${cap}`]);
  expect((await setDefault(1)).exitCode).toBe(0);
  const running = f.harness.behavior.runService("outbox");
  await f.advance(5_000);
  const [stale] = await f.asks();
  expect(stale.question).toContain("$1 cap");
  expect((await setDefault(10)).exitCode).toBe(0);
  expect(await f.asks()).toEqual([]);
  await expect(f.rpc("ask.answer", { id: stale.id, version: stale.version, answer: { action: "option", option: 1 } }, client)).rejects.toThrow(/withdrawn/);
  await f.set("1");
  expect(await f.view()).toMatchObject({ spend: { held: true, cap: 1 } });
  const [held] = await f.asks();
  await f.report();
  f.prices.mockRejectedValueOnce(new Error("transient source error"));
  await f.advance(65_000);
  expect(await f.view()).toMatchObject({ spend: { usd: null, cap: 1, held: true, line: "spend unknown; existing cap hold remains" } });
  expect(await f.asks()).toEqual([held]);
  expect(f.received).toEqual([]);
  await f.advance(60_000);
  expect(await f.view()).toMatchObject({ spend: { usd: 1.25, cap: 1, held: true } });
  expect(await f.asks()).toEqual([held]);

  f.prices.mockRejectedValue(new Error("source offline"));
  await f.advance(125_000);
  expect(await f.view()).toMatchObject({ spend: { usd: null, held: false, line: "spend unknown; cap not enforced" } });
  expect(readAsk(f.db, held.id)?.withdrawnReason).toBeTruthy();
  expect(f.received.join()).toContain("The report is waiting.");
  running.controller.abort();
  await running.done;
});
