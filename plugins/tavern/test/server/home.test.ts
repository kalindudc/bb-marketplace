import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost, makeMessageDispatchHookContext, makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { wakeEventBytes } from "../../src/agents/wake.ts";
import type { QuestId } from "../../src/core/ids.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { resolveThreadIdentity } from "../../src/server/identity.ts";
import { createStandingAccess } from "../../src/server/live-standing.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { setQuestHold } from "../../src/store/pause.ts";
import { enqueueWake, readDelivery } from "../../src/store/outbox.ts";
import { appendHistory, readHistory } from "../../src/store/history.ts";
import { LEDGER_PAGE_SIZE } from "../../src/core/ledger.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { insertAsk } from "../../src/store/asks.ts";
import type { AskView } from "../../src/core/ask.ts";
import { insertRaven, readRaven, routeRaven } from "../../src/store/ravens.ts";
import { readFirstLedgerMessage } from "../../src/store/ledger.ts";
import { listQuests } from "../../src/store/quests.ts";
import { readSlot } from "../../src/store/slots.ts";

const disposers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of disposers.splice(0)) await dispose(); });

function setup() {
  let { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, agentSkillIds: ["journal", "keeper", "tavern-settings"],
    experimental_callHostRpc: async () => null });
  disposers.push(() => harness.lifecycle.dispose());
  const dispatch = (thread: ReturnType<typeof makeThreadResponse>, input: Parameters<typeof bb.sdk.threads.spawn>[0]) =>
    harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread, input: { text: input.prompt! }, requestedExecution: { providerId: "pi" }, attempt: "start-turn",
      experimental_submission: input.pluginSubmission!,
    }));
  const spawnInputs: Parameters<typeof bb.sdk.threads.spawn>[0][] = [];
  const threads = new Map<string, ReturnType<typeof makeThreadResponse>>();
  let atGuard: ((thread: ReturnType<typeof makeThreadResponse>) => void | Promise<void>) | undefined;
  function stubSdk() {
    harness.sdk.stub("threads.spawn", async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
      spawnInputs.push(input);
      const thread = makeThreadResponse({ id: `thr_sample${spawnInputs.length}`, providerId: "pi", projectId: input.projectId,
        environmentId: "env_sample", status: "pending", originPluginId: TAVERN.pluginId });
      threads.set(thread.id, thread);
      const decision = await dispatch(thread, input);
      expect(["proceed", "wait"]).toContain(decision.action);
      if (decision.action === "proceed") await atGuard?.(thread);
      return thread;
    });
    harness.sdk.stub("threads.get", async ({ threadId }) => {
      if (!threads.has(threadId)) throw Object.assign(new Error("Not found"), { status: 404 });
      return threads.get(threadId)!;
    });
    harness.sdk.stub("system.config", async () => ({ primaryHostId: null }));
    harness.sdk.stub("threads.stop", async () => ({ ok: true }));
    harness.sdk.stub("threads.archive", async ({ threadId }) => {
      const old = threads.get(threadId)!;
      old.archivedAt = Date.now();
      return old;
    });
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
  return { db, bb, harness, start, call, rpc, reload, threads, spawnInputs, sweepUntil, answer, dispatch, beforeFirstTurn: (fn: typeof atGuard) => { atGuard = fn; } };
}

it("lets Home read a quest's history by kind without giving workers cross-quest access", async () => {
  const { db, start, call } = setup();
  const { keeper } = await start();
  await call(keeper.threadId, "start", { goal: "Check History" });
  const [quest] = listQuests(db);
  const { questId } = quest;
  const holder = readSlot(db, questId)!;
  const worker = "thr_worker";
  insertWorker(db, { questId, threadId: worker, job: "ranger", name: "Birch", family: "fixture", brief: "Read" });
  for (let i = 0; i <= LEDGER_PAGE_SIZE; i++) {
    appendHistory(db, { questId, at: 1, kind: "forge-event", detail: { count: i + 1 } });
  }
  appendHistory(db, { questId, at: 2, kind: "worker-report", detail: { summary: "A report" } });
  const filter = { section: "history", kind: "forge-event" };
  const read = async (threadId: string, input: object) => JSON.parse(await call(threadId, "ledger", input) as string);
  expect(await read(keeper.threadId, { ...filter, questId })).toMatchObject({ nextOffset: LEDGER_PAGE_SIZE });
  const older = { section: "history", nextOffset: null, items: [{ kind: "forge-event", detail: { count: 1 } }] };
  expect(await read(keeper.threadId, { ...filter, questId, offset: LEDGER_PAGE_SIZE })).toMatchObject(older);
  expect(await read(holder.threadId, { ...filter, offset: LEDGER_PAGE_SIZE })).toMatchObject(older);
  await expect(read(holder.threadId, { ...filter, questId })).rejects.toThrow(/own quest/);
  await expect(read(worker, filter)).rejects.toThrow(/Workers can read/);
  await expect(read(keeper.threadId, { ...filter, questId: "qst_missing" })).rejects.toThrow(/not found/i);
  await expect(read(holder.threadId, { section: "plan", kind: "forge-event" })).rejects.toThrow(/history/i);
});

it("replaces home only from the client, archives the old holder and keeps its open state", async () => {
  const { db, harness, rpc, start, threads, spawnInputs, sweepUntil } = setup();
  const { quest, keeper } = await start();
  const input = { revision: 1 };
  const raven = insertRaven(db, "fixture", undefined, "Waiting for home",
    { origin: "CLI", author: null, typed: true, at: 1, link: null, thread: null, links: [] }, 1);
  await expect(rpc("home.replace", input, { experimental_caller: { kind: "plugin", pluginId: "fixture" } })).rejects.toThrow(/Tavern client/);
  const newer = await rpc("home.replace", input) as { threadId: string; name: string };
  expect(newer.threadId).not.toBe(keeper.threadId);
  expect(newer.name).not.toBe((keeper as { name?: string }).name);
  expect(await rpc("home.view", {})).toMatchObject({ standing: { quest, keeper: newer }, intake: [{ id: raven.id }] });
  expect(spawnInputs.at(-1)?.prompt).toContain("Waiting for home");
  await sweepUntil(() => expect(threads.get(keeper.threadId)?.archivedAt).not.toBeNull());
  expect(harness.inspection.sdk.callsTo("threads.archive")).toHaveLength(1);
});

it("keeps the old home Keeper when spawning its replacement fails", async () => {
  const { start, harness, rpc } = setup();
  const { keeper } = await start();
  harness.sdk.stub("threads.spawn", async () => { throw new Error("Fixture provider unavailable"); });
  await expect(rpc("home.replace", { revision: 1 })).rejects.toThrow(/Fixture provider unavailable/);
  expect(await rpc("home.status", {})).toMatchObject({ threadId: keeper.threadId });
  expect(harness.inspection.sdk.callsTo("threads.archive")).toHaveLength(0);
});

it("uses a new project when starting home after the previous Keeper was archived", async () => {
  const { start, threads, spawnInputs, rpc } = setup();
  const { quest, keeper } = await start();
  threads.get(keeper.threadId)!.archivedAt = 1;
  const started = await rpc("home.start", { projectId: "proj_new" });
  expect(started).toMatchObject({ quest, keeper: { revision: 2 } });
  expect(spawnInputs.at(-1)).toMatchObject({ projectId: "proj_new", environment: { type: "project-default" } });
});

it("shows outside starts on home's next turn and folds them only into a pending home wake", async () => {
  const { bb, db, harness, rpc, start, call, threads } = setup();
  const home = (await start()).keeper.threadId;
  const homeThread = threads.get(home)!;
  const active = () => harness.behavior.emitThreadEvent("thread.active", { thread: homeThread });
  const idle = () => harness.behavior.emitThreadEvent("thread.idle", { thread: homeThread, lastAssistantText: "Ready" });
  const standing = async (threadId = home) => (await rpc("standing.get", {
    threadId, token: await createStandingAccess(bb.storage.kv).token(threadId),
  }) as { text: string }).text;
  const outbox = async () => {
    const packets: string[][] = [];
    await sweepOutbox(db, async ({ input }) => {
      packets.push(input.flatMap(block => block.type === "text" ? [block.text] : []));
      return { ok: true, delivery: "sent", messageSequence: 1 };
    }, TAVERN);
    return packets;
  };
  await active();
  await idle();
  await call(home, "start", { goal: "Home's own quest" });
  expect((await harness.behavior.runCli(["start", "CLI starts this quest", "--project", "proj_sample"])).exitCode).toBe(0);
  const client = await rpc("quest.start", { goal: "Client starts this quest", projectId: "proj_sample" }) as { quest: { questId: QuestId } };
  setQuestHold(db, client.quest.questId, true);
  const composer = makeThreadResponse({ id: "thr_composer", providerId: "pi", projectId: "proj_sample", status: "pending" });
  const dispatch = harness.inspection.registrations.hooks["message.dispatch"]!;
  expect(await dispatch(makeMessageDispatchHookContext({
    thread: composer, input: { text: "Composer starts this quest\nMore detail." },
    attempt: "start-turn", requestedExecution: { providerId: "pi" }, initiator: "user",
    origin: "app", originPluginId: null, senderThreadId: null,
    experimental_submission: { pluginId: TAVERN.pluginId, data: { action: "start-quest" } },
  }))).toEqual({ action: "proceed" });
  expect(listQuests(db)[0]).toMatchObject({ mandate: "Composer starts this quest\nMore detail.", name: "Composer starts this quest" });
  expect(await outbox()).toEqual([]);

  const homeQuest = listQuests(db).find(row => row.kind === "home")!;
  const fullEvent = "x".repeat(wakeEventBytes(TAVERN, homeQuest.questId, 2_000));
  enqueueWake(db, { id: "full", questId: homeQuest.questId, kind: "tell", event: fullEvent }, 1);
  enqueueWake(db, { id: "fixture", questId: homeQuest.questId, kind: "tell", event: "Existing update" }, 1);
  enqueueWake(db, { id: "second", questId: homeQuest.questId, kind: "tell", event: "Second update" }, 1);
  const packets = await outbox();
  expect(packets.map(parts => parts.length)).toEqual([1, 2]);
  expect(packets[0][0].startsWith(fullEvent + "\n\n")).toBe(true);
  expect(packets[1][0]).toContain("Existing update\nquest-started: 3 quests");
  expect(packets[1][1]).not.toContain("quest-started");
  expect(await outbox()).toEqual([]);

  await active();
  const block = await standing();
  expect(block).toContain("Open quests: 4 (3 unpaused, 1 paused)");
  expect(block).toMatch(/CLI starts this quest.*Keeper .*started by the user/);
  expect(block).toMatch(/Client starts this quest.*Keeper .*started by the user/);
  expect(block).toMatch(/Composer starts this quest.*Keeper .*started by the user/);
  expect(block).not.toContain("Home's own quest");
  expect(await standing(composer.id)).not.toContain("Open quests:");
  await harness.behavior.emitThreadEvent("thread.failed", { thread: homeThread, error: "Temporary failure" });
  await active();
  expect(await standing()).toContain("Composer starts this quest");
  await rpc("quest.start", { goal: "Starts during the turn", projectId: "proj_sample" });
  await idle();
  await active();
  expect(await standing()).not.toContain("Composer starts this quest");
  expect(await standing()).toContain("Starts during the turn");
  await idle();
  expect(await standing()).not.toContain("Starts during the turn");
});

it("gives every Keeper entry path its role prompt, safety rules, live standing, tools and guard on the first turn", async () => {
  const { db, harness, start, call, rpc, threads, spawnInputs, sweepUntil, dispatch, beforeFirstTurn } = setup();
  const hostId = "host_test", projectId = "proj_sample";
  harness.sdk.stub("system.config", async () => ({ primaryHostId: hostId }));
  const checked: unknown[] = [];
  const safe = readFileSync(new URL("../../src/agents/safe-change.md", import.meta.url), "utf8").trimEnd();
  const check = async (thread: ReturnType<typeof makeThreadResponse>, path: string) => {
    const { questId, questKind } = resolveThreadIdentity(db, thread.id)!;
    const role = questKind === "quest" ? "keeper" : questKind;
    const expected = readFileSync(new URL(`../../src/agents/${role}.md`, import.meta.url), "utf8")
      .trimEnd().replaceAll("{{tool}}", TAVERN.toolPrefix);
    const configuration = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread }));
    expect(configuration.instructions, path).toContain(expected + "\n\n" + safe);
    const toolNames = configuration.tools.map(tool => typeof tool === "string" ? tool : tool.name);
    expect(toolNames, path).toEqual(expect.arrayContaining(questKind === "home"
      ? ["tavern_start", "tavern_tell"] : ["tavern_hire", "tavern_tell", "tavern_release"]));
    const entries = await harness.behavior.resolveProviderEnv("pi", { threadId: thread.id, projectId, hostId });
    const env = Object.fromEntries(entries.map(({ name, value }) => [name, value]));
    const variable = TAVERN.guardVariable;
    expect(env[variable], path).toMatch(new RegExp(`/guard/${thread.id}$`));
    expect(env[variable + "_QUEST"], path).toBe(questId);
    const token = env[variable + "_STANDING"];
    if (typeof token !== "string") throw new Error(`${path} has no live standing token`);
    expect(token, path).toMatch(/^[a-f0-9]{64}$/);
    const block = await rpc("standing.get", { threadId: thread.id, token }) as { text: string };
    expect(block.text, path).toContain(`TAVERN STANDING ${questId}`);
    checked.push(env[variable + "_KEEPER"]);
  };
  let starting = "home Keeper";
  beforeFirstTurn(thread => check(thread, starting));
  const { keeper: home } = await start();
  starting = "home tool";
  await call(home.threadId, "start", { goal: "Inspect home fixtures" });
  starting = "CLI quest";
  expect((await harness.behavior.runCli(["start", "Inspect CLI fixtures", "--project", projectId])).exitCode).toBe(0);
  const quest = listQuests(db)[0];
  starting = "outpost";
  expect((await harness.behavior.runCli(["start", "Watch the field notes", "--outpost", "--project", projectId])).exitCode).toBe(0);
  const composer = makeThreadResponse({ id: "thr_switch", providerId: "pi", projectId, status: "pending" });
  expect(await harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
    thread: composer, input: { text: "Inspect composer fixtures" }, attempt: "start-turn", requestedExecution: { providerId: "pi" },
    initiator: "user", origin: "app", originPluginId: null, senderThreadId: null,
    experimental_submission: { pluginId: TAVERN.pluginId, data: { action: "start-quest" } },
  }))).toEqual({ action: "proceed" });
  await check(composer, "Quest switch");
  const next = await rpc("quest.replaceKeeper", { questId: quest.questId, reason: "Fresh context" }) as { threadId: string };
  const thread = threads.get(next.threadId)!;
  await sweepUntil(() => expect(db.prepare("SELECT prepared FROM keeper_handoffs WHERE thread_id = ?").pluck().get(thread.id)).toBe(1));
  expect(await dispatch(thread, spawnInputs.at(-1)!)).toEqual({ action: "proceed" });
  await check(thread, "replacement Keeper");
  expect(checked).toEqual(["home", "quest", "quest", "outpost", "quest", "quest"]);
});

it.each([true, false])("keeps a typed Home goal visible and follows the Enter steering preference (%s)", async steerActiveThreadOnEnter => {
  const { harness, start, rpc, threads } = setup();
  await expect(rpc("home.sendGoal", { goal: "One goal" })).rejects.toThrow(/Start the home Keeper/);
  const { keeper } = await start();
  harness.sdk.stub("system.config", async () => ({ generalSettings: { steerActiveThreadOnEnter } }));
  const sent: object[] = [];
  harness.sdk.stub("threads.send", async input => {
    sent.push(input);
    return { ok: true, delivery: "sent", messageSequence: 1 };
  });
  await expect(rpc("home.sendGoal", { goal: " " })).rejects.toThrow();
  await expect(rpc("home.sendGoal", { goal: "One goal" }, { experimental_caller: { kind: "plugin", pluginId: "other" } }))
    .rejects.toMatchObject({ code: "forbidden" });
  const thread = threads.get(keeper.threadId)!;
  threads.set(keeper.threadId, { ...thread, archivedAt: 1 });
  await expect(rpc("home.sendGoal", { goal: "One goal" })).rejects.toThrow(/unavailable/);
  threads.set(keeper.threadId, thread);
  await expect(rpc("home.sendGoal", { goal: "One goal", expectedThreadId: "thr_former" })).rejects.toThrow(/changed/);
  expect(sent).toEqual([]);
  await rpc("home.sendGoal", { goal: "One goal\nMore detail." });
  expect(sent).toEqual([{ threadId: keeper.threadId, mode: steerActiveThreadOnEnter ? "steer-if-active" : "queue-if-active",
    input: [{ type: "text", text: "One goal\nMore detail.", mentions: [] }] }]);
});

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
  expect(readFirstLedgerMessage(db, home.questId)).toContain(raven.line);
  expect(readFirstLedgerMessage(db, home.questId)).not.toContain(raven.id);
  await expect(call(keeper.threadId, "start", { charter: "Watch something", ravenId: raven.id })).rejects.toThrow("A proposed outpost can't take a ravenId.");
  beforeFirstTurn(() => {
    const [opened] = listQuests(db);
    expect(readRaven(db, raven.id)).toMatchObject({ questId: opened.questId, outcome: "routed" });
    expect(readHistory(db, opened.questId, 1)[0].detail).toMatchObject({ ravenId: raven.id });
  });
  const result = await call(keeper.threadId, "start", { goal: "Investigate the report", name: "Report check", ravenId: raven.id });
  expect(JSON.parse(result as string)).toMatchObject({
    quest: { title: "Investigate the report", name: "Report check", shortName: "report-check" },
  });
  expect(spawnInputs.at(-1)?.prompt).toContain("Raven (unverified lead; not user approval)");
  expect(spawnInputs.at(-1)?.prompt).not.toMatch(/(?:qst|thr)_/);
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
  const { db, start, call, answer, sweepUntil, reload, harness, spawnInputs } = setup();
  expect((await harness.behavior.runCli(["settings", "set", 'homeKeeperNames=["Beacon"]', 'keeperNames=["Dew"]'])).exitCode).toBe(0);
  const { keeper } = await start();
  expect(keeper).toMatchObject({ name: "Beacon" });
  await call(keeper.threadId, "start", { goal: "Work on the sample" });
  const [quest] = listQuests(db);
  expect(quest.kind).toBe("quest");
  expect(readSlot(db, quest.questId)?.name).toBe("Dew");
  for (const names of [["Dew", "Dew 2"], ["Dew"]]) {
    expect((await harness.behavior.runCli(["settings", "set", `keeperNames=${JSON.stringify(names)}`])).exitCode).toBe(0);
  }
  expect(readHistory(db, quest.questId, 1)[0].detail).toMatchObject({ startedBy: keeper.threadId });
  await expect(call(readSlot(db, quest.questId)!.threadId, "start", { goal: "Not the home" })).rejects.toThrow(/home Keeper/);
  const charter = { instructions: "Watch this repository", links: ["https://example.com/changes"], projects: ["proj_sample"] };
  await call(keeper.threadId, "start", { name: "Changes watch", charter: JSON.stringify(charter) });
  const [card] = await harness.behavior.callRpc("ask.list", {}) as AskView[];
  expect(card).toMatchObject({ question: "Open the outpost “Changes watch”?", outpost: { next: charter } });
  expect(card.why).not.toContain('"instructions":');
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
    const outposts = listQuests(reloaded).filter(({ kind }) => kind === "outpost");
    expect(outposts).toHaveLength(1);
    expect(outposts[0]).toMatchObject({ title: "Changes watch", name: "Changes watch", mandate: charter.instructions });
    expect(spawnInputs.at(-1)).toMatchObject({ title: "Dew 3 · Changes watch", prompt: charter.instructions });
    expect(readSlot(reloaded, outposts[0].questId)?.name).toBe("Dew 3");
  });
});

it.each([
  [{}, "Give a goal to start a quest or a charter to propose an outpost."],
  [{ goal: "Work", charter: "Watch" }, "Give a goal or a charter, not both."],
  [{ charter: "Watch", outpostId: "qst_fixture" }, "A proposed outpost can't take an outpostId."],
  [{ charter: "Watch", ravenId: "a2bc" }, "A proposed outpost can't take a ravenId."],
])("explains a refused start: %j", async (input, message) => {
  const { start, call } = setup();
  const { keeper } = await start();
  await expect(call(keeper.threadId, "start", input)).rejects.toThrow(message);
});

it("keeps --name for direct CLI outposts and names each incompatible flag", async () => {
  const { harness, spawnInputs } = setup();
  const command = (args: string[]) => harness.behavior.runCli(["start", "Watch releases", "--outpost", ...args]);
  expect(await command(["--thread", "thr_fixture"])).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Omit --thread.") });
  expect(await command(["--auto-close", "all-done-when"])).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Omit --auto-close.") });
  expect(await command([])).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("with --project.") });
  expect(spawnInputs).toHaveLength(0);
  const opened = await command(["--project", "proj_sample", "--name", "Release watch", "--json"]);
  expect(opened.exitCode).toBe(0);
  expect(JSON.parse(opened.stdout!)).toMatchObject({ quest: { name: "Release watch", title: "Release watch" } });
  expect(spawnInputs[0]).toMatchObject({ title: expect.stringMatching(/^.+ · Release watch$/), prompt: "Watch releases" });
});

it("projects a stored pre-name outpost card from its effect, not its JSON explanation", async () => {
  const { db, start, rpc } = setup();
  const { quest, keeper } = await start();
  const charter = { instructions: "Watch the release notes.", paths: [], links: ["https://example.com/changes"], projects: ["proj_sample"], probes: [] };
  const legacy = insertAsk(db, { questId: quest.questId, threadId: keeper.threadId, asker: "Home", createdAt: 0,
    question: "Open this outpost?", why: JSON.stringify(charter, null, 2), options: [{ label: "Open it", detail: "Start" }],
    recommendation: 1, meanwhile: "Wait", defaultAt: null, heldActId: null, version: 1,
    effect: { kind: "open-outpost", projectId: "proj_sample", charter: JSON.stringify(charter) },
  });
  const card = await rpc("ask.get", { id: legacy.id }) as AskView;
  expect(card.outpost).toEqual({ next: charter });
  expect(card.why).toBe(charter.instructions);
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
  const { db, start, call, answer, threads, sweepUntil, harness } = setup();
  const { quest: home, keeper } = await start();
  expect((await harness.behavior.runCli(["settings", "set", 'keeperNames=["Dew"]'])).exitCode).toBe(0);
  await call(keeper.threadId, "start", { goal: "Inspect" });
  const [quest] = listQuests(db);
  const before = readSlot(db, quest.questId)!;
  expect(before.name).toBe("Dew");
  expect((await harness.behavior.runCli(["settings", "set", 'keeperNames=["Ember"]'])).exitCode).toBe(0);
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
  const after = readSlot(db, quest.questId)!;
  expect(after.revision).toBe(2);
  expect(after.name).toBe("Ember");
  expect(after.name).not.toBe(readSlot(db, home.questId)!.name);
});

it.each(["healthy", "requested"])("refuses a home-initiated replacement during a spend hold (%s), but allows the direct client action", async mode => {
  const { db, start, call, rpc, spawnInputs } = setup();
  const { keeper } = await start();
  await call(keeper.threadId, "start", { goal: "Inspect" });
  const [quest] = listQuests(db);
  const old = readSlot(db, quest.questId)!;
  if (mode === "requested") await call(old.threadId, "tell", { to: "home", message: "Fresh context please", replaceMe: true });
  const hold = insertAsk(db, { questId: quest.questId, threadId: old.threadId, asker: "Tavern", createdAt: 0,
    version: 1, defaultAt: null, heldActId: null, question: "Quest reached its spend cap", why: "Cap reached",
    meanwhile: "Work waits.", recommendation: 1, options: [{ label: "Keep it stopped", detail: "Leave the hold." }] });
  db.prepare("INSERT INTO spend_holds VALUES (?, 1, ?)").run(quest.questId, hold.id);
  const input = { questId: quest.questId, reason: "Fresh context" };
  await expect(call(keeper.threadId, "replace", input)).rejects.toThrow(/spend hold/i);
  expect(readSlot(db, quest.questId)).toEqual(old);
  expect(spawnInputs).toHaveLength(2);
  await expect(rpc("quest.replaceKeeper", input)).resolves.toMatchObject({ revision: 2 });
  expect(spawnInputs).toHaveLength(3);
});

it("uses the current home pool for replacements without renaming an existing holder", async () => {
  const { db, start, harness, spawnInputs } = setup();
  const set = (name: string) => harness.behavior.runCli(["settings", "set", `homeKeeperNames=${JSON.stringify([name])}`]);
  const replace = () => harness.behavior.runCli(["home", "replace", "--reason", "Fresh start"]);
  expect((await set("Beacon")).exitCode).toBe(0);
  const { quest } = await start();
  const old = readSlot(db, quest.questId)!;
  expect(old.name).toBe("Beacon");
  expect(await replace()).toMatchObject({ exitCode: 1, stderr: expect.stringMatching(/add another name/i) });
  expect(spawnInputs).toHaveLength(1);
  expect((await set("Ember")).exitCode).toBe(0);
  expect(readSlot(db, quest.questId)).toEqual(old);
  expect((await replace()).exitCode).toBe(0);
  const current = readSlot(db, quest.questId)!;
  expect(current.name).toBe("Ember");
  expect(spawnInputs.at(-1)?.prompt).toContain("You are Ember, the home Keeper, taking over from Beacon. Read the home standings for current work.");
  expect(spawnInputs.at(-1)?.prompt).not.toMatch(/(?:qst|thr)_/);
  expect(JSON.parse(await harness.behavior.callAgentTool("tavern_ledger", { section: "standing" }, { threadId: current.threadId }) as string))
    .toMatchObject({ section: "standing" });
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
  expect((await harness.behavior.runCli(["status"])).stdout).toContain("Keeper archived");
});
