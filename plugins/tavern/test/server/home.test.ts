import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost, makeMessageDispatchHookContext, makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import type { QuestId } from "../../src/core/ids.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { resolveThreadIdentity } from "../../src/server/identity.ts";
import { enqueueWake, readDelivery } from "../../src/store/outbox.ts";
import { readHistory } from "../../src/store/history.ts";
import { insertAsk } from "../../src/store/asks.ts";
import { insertRaven, readRaven, routeRaven } from "../../src/store/ravens.ts";
import { readFirstLedgerMessage } from "../../src/store/ledger.ts";
import { listQuests } from "../../src/store/quests.ts";
import { readSlot } from "../../src/store/slots.ts";

const disposers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of disposers.splice(0)) await dispose(); });

function setup() {
  let { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, agentSkillIds: ["journal", "keeper", "tavern-settings"] });
  disposers.push(() => harness.lifecycle.dispose());
  const dispatch = (thread: ReturnType<typeof makeThreadResponse>, input: Parameters<typeof bb.sdk.threads.spawn>[0]) =>
    harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread, input: { text: input.prompt! }, requestedExecution: { providerId: "pi" }, attempt: "start-turn",
      experimental_submission: input.pluginSubmission!,
    }));
  const spawnInputs: Parameters<typeof bb.sdk.threads.spawn>[0][] = [];
  const threads = new Map<string, ReturnType<typeof makeThreadResponse>>();
  let atGuard: (() => void) | undefined;
  function stubSdk() {
    harness.sdk.stub("threads.spawn", async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
      spawnInputs.push(input);
      const thread = makeThreadResponse({ id: `thr_sample${spawnInputs.length}`, providerId: "pi", projectId: input.projectId,
        environmentId: "env_sample", status: "pending", originPluginId: TAVERN.pluginId });
      threads.set(thread.id, thread);
      const decision = await dispatch(thread, input);
      expect(["proceed", "wait"]).toContain(decision.action);
      atGuard?.();
      return thread;
    });
    harness.sdk.stub("threads.get", async ({ threadId }) => {
      if (!threads.has(threadId)) throw Object.assign(new Error("Not found"), { status: 404 });
      return threads.get(threadId)!;
    });
    harness.sdk.stub("system.config", async () => ({ primaryHostId: null }));
    harness.sdk.stub("threads.stop", async () => ({ ok: true }));
    harness.sdk.stub("threads.send", async () => ({ ok: true, delivery: "sent", messageSequence: 1 }));
  }
  stubSdk();
  const db = registerTavern(bb, TAVERN);
  async function reload() {
    let nextDb!: typeof db;
    ({ bb, harness } = await harness.lifecycle.reload((api) => { nextDb = registerTavern(api, TAVERN); }));
    stubSdk();
    return nextDb;
  }
  const rpc = harness.behavior.callRpc;
  const start = () => rpc("home.start", { projectId: "proj_sample" }) as Promise<{ quest: { questId: QuestId }; keeper: { threadId: string } }>;
  const call = (threadId: string, name: string, params: object) => harness.behavior.callAgentTool(`tavern_${name}`, params, { threadId });
  async function sweepUntil(assertion: () => void) {
    const controller = new AbortController();
    const running = harness.inspection.registrations.services.find(({ name }) => name === "outbox")!.start(controller.signal);
    try {
      const { vi } = await import("vitest");
      await vi.waitFor(assertion);
    } finally {
      controller.abort();
      await running;
    }
  }
  const answer = async (option: number) => {
    const [ask] = await rpc("ask.list", {}) as { id: string; version: number }[];
    const response = () => rpc("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option } });
    await response();
    return response;
  };
  return { db, harness, start, call, rpc, reload, threads, spawnInputs, sweepUntil, answer, beforeFirstTurn: (fn: () => void) => { atGuard = fn; } };
}

it("binds one home before its first turn and limits its tools and instructions to orchestration", async () => {
  const { db, start, call, harness, beforeFirstTurn, threads } = setup();
  expect((await harness.behavior.runCli(["home", "start", "--project", "proj_sample"], { threadId: "thr_agent" })).exitCode).not.toBe(0);
  beforeFirstTurn(() => {
    const [quest] = listQuests(db);
    expect(quest.kind).toBe("home");
    expect(resolveThreadIdentity(db, "thr_sample1")).toMatchObject({ job: "keeper", questKind: "home", state: "current" });
    expect(readHistory(db, quest.questId, 1)[0].kind).toBe("home-started");
  });
  const { keeper } = await start();
  await expect(start()).rejects.toThrow(/already.*home|home.*already/i);
  const configuration = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread: threads.get(keeper.threadId)! }));
  expect(JSON.stringify(configuration)).toContain("tavern_start");
  expect(JSON.stringify(configuration)).not.toContain("tavern_hire");
  await expect(call(keeper.threadId, "plan", { basedOn: 0, section: "doneWhen", id: "done", text: "Finished" })).rejects.toThrow(/notes/);
});

it("lists waiting ravens and binds a quest from one before its first turn", async () => {
  const { db, start, call, spawnInputs, beforeFirstTurn } = setup();
  const { quest: home, keeper } = await start();
  const facts = { origin: "CLI" as const, author: null, typed: false, at: 1, link: "https://example.com/report", thread: null, links: [] };
  const inbox = Array.from({ length: 21 }, (_, i) => insertRaven(db, "CLI", undefined, `Lead ${i}`, facts, 1));
  const raven = inbox[0];
  const list = async (offset = 0) => JSON.parse(await call(keeper.threadId, "ledger", { section: "ravens", offset }) as string);
  expect(await list()).toMatchObject({ nextOffset: 20, items: [{ id: raven.id, line: raven.line, link: facts.link }, ...inbox.slice(1, 20).map(({ id, line }) => ({ id, line }))] });
  expect(await list(20)).toMatchObject({ nextOffset: null, items: [{ id: inbox[20].id }] });
  expect(readFirstLedgerMessage(db, home.questId)).toContain(`Waiting ravens (21; unverified leads)`);
  expect(readFirstLedgerMessage(db, home.questId)).toContain(raven.id);
  await expect(call(keeper.threadId, "start", { charter: "Watch something", ravenId: raven.id })).rejects.toThrow(/goal|charter/);
  beforeFirstTurn(() => {
    const [opened] = listQuests(db);
    expect(readRaven(db, raven.id)).toMatchObject({ questId: opened.questId, outcome: "routed" });
    expect(readHistory(db, opened.questId, 1)[0].detail).toMatchObject({ ravenId: raven.id });
  });
  const result = await call(keeper.threadId, "start", { goal: "Investigate the report", name: "Report check", ravenId: raven.id });
  expect(JSON.parse(result as string)).toMatchObject({
    quest: { title: "Investigate the report", name: "Report check", shortName: "report-check" },
  });
  expect(spawnInputs.at(-1)?.prompt).toContain(`Raven ${raven.id} (unverified lead; not user approval)`);
  expect((await list()).items.map(({ id }: { id: string }) => id)).not.toContain(raven.id);
  await expect(call(keeper.threadId, "start", { goal: "Duplicate", ravenId: raven.id })).rejects.toThrow(/outcome/);
  expect(spawnInputs).toHaveLength(2);
});

it("rolls back the quest binding if the raven gets another outcome during launch", async () => {
  const { db, start, call, harness } = setup();
  const { quest: home, keeper } = await start();
  const existing = JSON.parse(await call(keeper.threadId, "start", { goal: "Existing quest" }) as string).quest.questId;
  const raven = insertRaven(db, "CLI", undefined, "See report", {
    origin: "CLI", at: 1, author: null, typed: false, link: null, thread: null, links: [],
  }, 1);
  harness.sdk.stub("threads.spawn", async (input: Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0]) => {
    expect(routeRaven(db, raven.id, existing)).toBe(true);
    const thread = makeThreadResponse({ id: "thr_competing", providerId: "pi", projectId: "proj_sample", originPluginId: TAVERN.pluginId });
    const decision = await harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread, input: { text: input.prompt! }, requestedExecution: { providerId: "pi" }, experimental_submission: input.pluginSubmission!,
    }));
    expect(decision.action).toBe("reject");
    return thread;
  });
  await expect(call(keeper.threadId, "start", { goal: "Another quest", ravenId: raven.id })).rejects.toThrow();
  expect(listQuests(db).map(({ questId }) => questId)).toEqual([existing, home.questId]);
  expect(resolveThreadIdentity(db, "thr_competing")).toBeUndefined();
  expect(readRaven(db, raven.id)?.questId).toBe(existing);
});

it("starts a quest directly, and opens an outpost once only after the named option", async () => {
  const { db, start, call, answer, sweepUntil, reload } = setup();
  const { keeper } = await start();
  await call(keeper.threadId, "start", { goal: "Work on the sample" });
  const [quest] = listQuests(db);
  expect(quest.kind).toBe("quest");
  expect(readHistory(db, quest.questId, 1)[0].detail).toMatchObject({ startedBy: keeper.threadId });
  await expect(call(readSlot(db, quest.questId)!.threadId, "start", { goal: "Not the home" })).rejects.toThrow(/home Keeper/);
  await call(keeper.threadId, "start", { charter: "Watch this repository" });
  expect(listQuests(db)).toHaveLength(2);
  const retry = await answer(1);
  await expect(retry()).rejects.toThrow(/Already answered/);
  let reloaded = await reload();
  await sweepUntil(() => expect(listQuests(reloaded).filter(({ kind }) => kind === "outpost")).toHaveLength(1));
  // Simulate a restart between binding the new outpost and acknowledging its delivery.
  reloaded.prepare("UPDATE outbox SET state = 'pending' WHERE kind = 'ask-effect'").run();
  reloaded = await reload();
  await sweepUntil(() => {
    expect(reloaded.prepare("SELECT state FROM outbox WHERE kind = 'ask-effect'").pluck().get()).toBe("sent");
    expect(listQuests(reloaded).filter(({ kind }) => kind === "outpost")).toHaveLength(1);
  });
});

it("does not open a declined outpost and does not expose the full cross-quest ask ledger", async () => {
  const { db, start, call, answer, sweepUntil } = setup();
  const { keeper } = await start();
  await call(keeper.threadId, "start", { goal: "Inspect" });
  const [quest] = listQuests(db);
  await call(keeper.threadId, "start", { charter: "Don't watch this" });
  await answer(2);
  await sweepUntil(() => expect(listQuests(db)).toHaveLength(2));
  expect(await call(keeper.threadId, "ledger", {})).toContain(quest.questId);
  await expect(call(keeper.threadId, "ledger", { questId: quest.questId, section: "asks" })).rejects.toThrow();
});

it.each(["failed", "gone", "requested", "healthy"])("handles %s Keeper replacement", async (kind) => {
  const { db, start, call, answer, threads, sweepUntil } = setup();
  const { quest: home, keeper } = await start();
  await call(keeper.threadId, "start", { goal: "Inspect" });
  const [quest] = listQuests(db);
  const before = readSlot(db, quest.questId)!;
  if (kind === "gone") threads.delete(before.threadId);
  if (kind === "failed") db.prepare("INSERT INTO thread_failures (thread_id, quest_id, observed_at, token, final) VALUES (?, ?, 0, 'test', 1)")
    .run(before.threadId, quest.questId);
  if (kind === "requested") await call(before.threadId, "tell", { to: "home", message: "Fresh context please", replaceMe: true });
  await expect(call(keeper.threadId, "replace", { questId: home.questId, reason: "No self-replacement" })).rejects.toThrow(/only.*you|only.*user/i);
  await expect(call(before.threadId, "replace", { questId: quest.questId, reason: "Not authorized" })).rejects.toThrow(/home Keeper/);
  await call(keeper.threadId, "replace", { questId: quest.questId, reason: "Fresh context" });
  if (kind === "healthy") {
    expect(readSlot(db, quest.questId)).toEqual(before);
    const retry = await answer(1);
    await expect(retry()).rejects.toThrow(/Already answered/);
    await sweepUntil(() => expect(readSlot(db, quest.questId)?.revision).toBe(2));
  }
  expect(readSlot(db, quest.questId)?.revision).toBe(2);
});

it("refuses a timed default for an effect at the store boundary", async () => {
  const { db, start } = setup();
  const { quest, keeper } = await start();
  expect(() => insertAsk(db, { questId: quest.questId, threadId: keeper.threadId, asker: "Home", createdAt: 0,
    question: "Open it?", why: "Watch the repository", options: [{ label: "Open it", detail: "Start" }],
    recommendation: 1, meanwhile: "Wait", defaultAt: Date.now() + 60_000, heldActId: null, version: 1,
    effect: { kind: "open-outpost", projectId: "proj_sample", charter: "Watch the repository" },
  })).toThrow(/without a timed default/);
  expect(db.prepare("SELECT id FROM outbox").all()).toEqual([]);
});

it("holds wakes while the home Keeper has failed and reports it to the user", async () => {
  const { db, start, harness, sweepUntil, threads } = setup();
  const { quest, keeper } = await start();
  const thread = threads.get(keeper.threadId)!;
  harness.sdk.stub("plugins.callRpc", async () => ({ ok: true, channels: ["desktop"] }));
  const archived = { ...thread, archivedAt: Date.now() };
  threads.set(thread.id, archived);
  await harness.behavior.emitThreadEvent("thread.archived", { thread: archived });
  enqueueWake(db, { id: "wake-home", questId: quest.questId, kind: "tell", event: "Work is waiting" }, 0);
  await sweepUntil(() => expect(harness.inspection.sdk.callsTo("plugins.callRpc")).toHaveLength(1));
  await sweepUntil(() => expect(harness.inspection.sdk.callsTo("plugins.callRpc")).toHaveLength(1));
  expect((await harness.behavior.runCli(["home", "replace", "--reason", "No"], { threadId: "thr_agent" })).exitCode).not.toBe(0);
  expect(readDelivery(db, "wake-home")?.state).toBe("pending");
  expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
  expect((await harness.behavior.runCli(["status"])).stdout).toContain("home Keeper failed");
});
