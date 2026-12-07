import {
  createFakePluginHost, makeMessageDispatchHookContext, makePluginAgentConfigurationContext, makeQueueEntry, makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { TAVERN } from "../../src/plugin-id.ts";
import { KEEPER_NAMES } from "../../src/core/names.ts";
import { createQuest } from "../../src/store/quests.ts";
import { readHistory } from "../../src/store/history.ts";
import { setQuestHold } from "../../src/store/pause.ts";
import { registerTavern } from "../../server.ts";
import { resolveThreadIdentity } from "../../src/server/identity.ts";

const keeper = makeThreadResponse({ id: "thr_keeper", providerId: "pi", projectId: "proj_sample" });
const closure = { summary: "Finished", doneWhen: [{ id: "check", evidence: "npm test passed" }], notDone: "Nothing" };
const setCheck = { basedOn: 0, section: "doneWhen", id: "check", text: "Tests pass" };

it("reserves live Keeper names across the server and reuses the oldest fully retired name", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    const slots = KEEPER_NAMES.slice(0, -1).map((name, i) => createQuest(db, {
      kind: i === 0 ? "home" : "quest", title: "Existing", shortName: "existing", mandate: "Test",
      keeper: { name, threadId: `thr_existing${i}` }, projectId: "proj_elsewhere",
    }, 1));
    const close = (i: number, at: number) => {
      db.prepare("UPDATE quests SET state = 'closed' WHERE quest_id = ?").run(slots[i].questId);
      db.prepare("INSERT INTO history (quest_id, at, kind, detail) VALUES (?, ?, 'quest-closed', '{}')").run(slots[i].questId, at);
    };
    const deleteThread = (i: number, at: number) => harness.behavior.emitThreadEvent("thread.deleted", {
      thread: makeThreadResponse({ id: `thr_existing${i}`, deletedAt: at }),
    });
    close(1, 10); // Closed but can still reopen.
    close(2, 50);
    await deleteThread(2, 20);
    close(3, 15);
    await deleteThread(3, 30);
    await deleteThread(4, 5); // Open and can still get a replacement.
    harness.sdk.stub("threads.get", async ({ threadId }) => ({ ...keeper, id: threadId }));
    const start = (threadId: string) => harness.behavior.callRpc("quest.start", { goal: "Adopt", threadId });
    expect(await start("thr_first")).toMatchObject({ keeper: { name: KEEPER_NAMES.at(-1) } });
    expect(await start("thr_second")).toMatchObject({ keeper: { name: KEEPER_NAMES[3] } });
    expect(await start("thr_third")).toMatchObject({ keeper: { name: KEEPER_NAMES[2] } });
    expect(await start("thr_fourth")).toMatchObject({ keeper: { name: `${KEEPER_NAMES[0]} 2` } });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("registers the Keeper and writes history before the first dispatch reaches the guard", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: TAVERN.pluginId,
  });
  const db = registerTavern(bb, TAVERN);
  try {
    expect((await harness.behavior.runCli(["settings", "set", "keeperModel=fixture/model", "keeperReasoning=low"])).exitCode).toBe(0);
    const dispatch = (token: string) => harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread: { ...keeper, originPluginId: TAVERN.pluginId, status: "pending" },
      requestedExecution: { providerId: "pi" }, attempt: "start-turn",
      experimental_submission: { pluginId: TAVERN.pluginId, data: token },
    }));
    expect(await dispatch("unknown-token")).toMatchObject({ action: "reject" });
    const atGuard = vi.fn(async () => {
      const owner = resolveThreadIdentity(db, keeper.id)!;
      expect(owner).toMatchObject({ job: "keeper", state: "current" });
      expect(readHistory(db, owner.questId, 1)[0]).toMatchObject({ kind: "quest-started" });
      return { primaryHostId: null };
    });
    harness.sdk.stub("system.config", atGuard);
    harness.sdk.stub("threads.spawn", async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
      expect(input).toMatchObject({ projectId: keeper.projectId, providerId: "pi", model: "fixture/model",
        reasoningLevel: "low", title: expect.stringMatching(/^\S+ · Loop check$/), prompt: "Test the loop" });
      expect(await dispatch(input.pluginSubmission!.data as string)).toEqual({ action: "proceed" });
      return keeper;
    });
    expect(await harness.behavior.callRpc("quest.start", { goal: "Test the loop", name: "Loop check", projectId: keeper.projectId }))
      .toMatchObject({ quest: { title: "Test the loop" }, keeper: { threadId: keeper.id } });
    expect(atGuard).toHaveBeenCalledTimes(1);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("accepts an explicit CLI name while retaining the goal as the title", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  registerTavern(bb, TAVERN);
  try {
    harness.sdk.stub("threads.get", async ({ threadId }) => ({ ...keeper, id: threadId }));
    const goal = "Compare two documentation drafts and recommend a title";
    for (const name of ["a".repeat(33), "Not/a name", "Two\nlines"]) {
      const invalid = await harness.behavior.runCli(["start", goal, "--thread", keeper.id, "--name", name]);
      expect(invalid.exitCode).not.toBe(0);
      expect(invalid.stderr).toContain("plain words");
    }
    const result = await harness.behavior.runCli(["start", goal, "--thread", keeper.id, "--name", "Readme options", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout!)).toMatchObject({
      quest: { title: goal, name: "Readme options", shortName: "readme-options" },
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("adopts only an unassigned Pi thread; a worker and another Keeper cannot be adopted", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    harness.sdk.stub("threads.get", async ({ threadId }) => threadId === "thr_running"
      ? makeThreadResponse({ ...keeper, id: threadId, status: "active", runtime: { displayStatus: "active" } })
      : { ...keeper, id: threadId });
    const start = (threadId: string) => harness.behavior.callRpc("quest.start", { goal: "Adopt", threadId });
    const cli = await harness.behavior.runCli(["start", "Adopt", "--thread", keeper.id], { threadId: "thr_agent" });
    expect(cli.exitCode).not.toBe(0);
    expect(cli.stderr).toContain("outside an agent thread");
    await expect(harness.behavior.callRpc("quest.start", { goal: "Adopt", threadId: keeper.id }, {
      experimental_caller: { kind: "plugin", pluginId: "sample" },
    })).rejects.toThrow(/Tavern client/);
    await expect(start("thr_running")).rejects.toThrow(/not running/);
    const first = await start(keeper.id) as { quest: { questId: string } };
    db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES ('thr_worker', ?, 'smith', 'Juno', 'test', 'active')").run(first.quest.questId);
    await expect(start(keeper.id)).rejects.toThrow(/already belongs/);
    await expect(start("thr_worker")).rejects.toThrow(/already belongs/);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("scopes plan, ledger and close to the current Keeper and reopens only for new typed text", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    const quest = createQuest(db, { kind: "quest", title: "Sample", shortName: "sample", mandate: "Test",
      keeper: { name: "Wren", threadId: keeper.id } }, 0);
    db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES ('thr_worker', ?, 'smith', 'Juno', 'test', 'active')").run(quest.questId);
    harness.sdk.stub("threads.get", async ({ threadId }) => {
      expect(threadId).toBe("thr_worker");
      throw Object.assign(new Error("Worker is already gone"), { status: 404 });
    });
    db.prepare(`INSERT INTO slot_holders (quest_id, revision, thread_id, name, started_at, ended_at, reason)
      VALUES (?, 2, 'thr_former', 'Pine', 0, 1, 'fenced')`).run(quest.questId);
    const call = (tool: string, params: object, threadId = keeper.id) =>
      harness.behavior.callAgentTool(`tavern_${tool}`, params, { threadId });
    for (const [tool, params] of [["plan", setCheck], ["ledger", { section: "plan" }], ["close", closure]] as const) {
      await expect(call(tool, { ...params, questId: quest.questId })).rejects.toThrow();
      if (tool !== "ledger") await expect(call(tool, params, "thr_worker")).rejects.toThrow(/current Keeper/);
      await expect(call(tool, params, "thr_former")).rejects.toThrow(/thr_keeper/);
    }
    await call("plan", setCheck);
    await expect(call("close", { ...closure, doneWhen: [] })).rejects.toThrow(/every done-when/);
    expect(await call("ledger", { section: "plan" })).toMatch(/Tests pass/);
    db.prepare(`INSERT INTO held_acts (id, quest_id, actor_thread_id, kind, exact_act, target, approver, state)
      VALUES ('grant-sample', ?, ?, 'merge', '{}', 'example', 'user', 'used')`).run(quest.questId, keeper.id);
    expect(await call("close", closure)).toContain("::tavern-ask");
    const closed = () => db.prepare("SELECT state FROM quests WHERE quest_id = ?").pluck().get(quest.questId);
    expect(closed()).toBe("open");
    for (const state of ["pending", "held"]) {
      db.prepare(`INSERT INTO outbox (id, quest_id, kind, payload, not_before, state)
        VALUES (?, ?, 'tell', 'The fixture can stay in the closed quest.', 0, ?)`).run(`prepared-${state}`, quest.questId, state);
    }
    await harness.behavior.callRpc("quest.close", { questId: quest.questId, ...closure });
    expect(closed()).toBe("closed");
    expect(db.prepare("SELECT state FROM outbox WHERE id LIKE 'prepared-%' ORDER BY id").pluck().all())
      .toEqual(["cancelled", "cancelled"]);
    await expect(call("plan", { ...setCheck, basedOn: 1, text: "Change a closed quest" })).rejects.toThrow(/new message/);
    const again = await harness.behavior.callRpc("quest.close", { questId: quest.questId, ...closure });
    expect(again).toEqual({ questId: quest.questId, state: "closed" });
    expect(await harness.behavior.callRpc("quest.status", { questId: quest.questId })).toMatchObject([{ state: "Done", closed: true, keeperFailed: false }]);
    setQuestHold(db, quest.questId, true);
    expect((await harness.behavior.runCli(["status"])).stdout).toContain("Completed");
    expect(harness.inspection.sdk.callsTo("threads.get")).toEqual([[{ threadId: "thr_worker" }]]);
    setQuestHold(db, quest.questId, false);
    expect(await call("ledger", { section: "plan" })).toMatch(/Tests pass/);
    const row = makeQueueEntry({ id: "stale", createdAt: 1, initiator: "user",
      content: [{ type: "text", text: "Earlier", mentions: [] }] });
    const dispatch = (overrides: Parameters<typeof makeMessageDispatchHookContext>[0]) =>
      harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
        thread: keeper, input: { text: "Continue" }, ...overrides,
      }));
    harness.sdk.stub("system.config", async () => ({ primaryHostId: null }));
    await dispatch({ initiator: "agent", senderThreadId: "thr_relay" });
    await dispatch({ queuedMessages: [row] });
    expect(closed()).toBe("closed");
    await dispatch({ initiator: "user", senderThreadId: null, origin: "app", originPluginId: null });
    expect(closed()).toBe("open");
    expect(readHistory(db, quest.questId, 4)).toMatchObject([
      { kind: "quest-reopened" }, { kind: "quest-resumed" }, { kind: "quest-paused" },
      { kind: "quest-closed", detail: { claims: { ...closure,
        doneWhen: [{ id: "check", evidence: "not met" }] }, observed: {
        verdicts: [], usedGrants: [{ id: "grant-sample", kind: "merge", target: "example" }],
      } } },
    ]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("rejects an explicit composer start without a goal or project, on non-Pi, or from an agent", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    const dispatch = harness.inspection.registrations.hooks["message.dispatch"]!;
    const make = (overrides: Parameters<typeof makeMessageDispatchHookContext>[0] = {}) => dispatch(makeMessageDispatchHookContext({
      thread: { ...keeper, status: "pending" }, requestedExecution: { providerId: "pi" },
      input: { text: "Choose a goal" }, attempt: "start-turn", origin: "app",
      initiator: "user", senderThreadId: null,
      experimental_submission: { pluginId: TAVERN.pluginId, data: { action: "start-quest" } }, ...overrides,
    }));
    expect(await make({ input: { text: " " } })).toMatchObject({ action: "reject", message: expect.stringMatching(/Write a goal/) });
    expect(await make({ project: { kind: "personal" } })).toMatchObject({ action: "reject", message: expect.stringMatching(/Pick a project/) });
    expect(await make({ requestedExecution: { providerId: "other" } })).toMatchObject({ action: "reject", message: expect.stringMatching(/Pi/) });
    expect(await make({ initiator: "agent", senderThreadId: "thr_other" })).toMatchObject({ action: "reject" });
    expect(resolveThreadIdentity(db, keeper.id)).toBeUndefined();
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("binds the new-thread pill on native Enter and rejects a home draft without sending it", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    harness.sdk.stub("system.config", async () => ({ primaryHostId: null }));
    const dispatch = (id: string, itemId: string, text: string) => harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread: { ...keeper, id, status: "pending" }, requestedExecution: { providerId: "pi" },
      attempt: "start-turn", initiator: "user", senderThreadId: null, origin: "app",
      input: { text, blocks: [{ type: "text", text, mentions: [{ start: 0, end: 7,
        resource: { kind: "plugin", pluginId: TAVERN.pluginId, itemId, label: "Tavern" } }] }] },
    }));
    await expect(harness.behavior.callRpc("draft.preview", { seed: 0 }, { experimental_caller: { kind: "client" } }))
      .resolves.toEqual({ keeper: "Alder", project: null, machine: null });
    const home = await dispatch("thr_home_draft", "new-quest:home", "@Tavern Ask about the launch");
    expect(home).toMatchObject({ action: "reject", message: expect.stringMatching(/Use Send to/) });
    expect(resolveThreadIdentity(db, "thr_home_draft")).toBeUndefined();
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
    await expect(dispatch("thr_empty", "new-quest:quest:0:", "@Tavern")).resolves.toMatchObject({ action: "reject", message: expect.stringMatching(/Write a goal/) });
    await expect(dispatch("thr_native", "new-quest:quest:0:Field notes", "@Tavern Write the field notes")).resolves.toMatchObject({ action: "proceed" });
    const owner = resolveThreadIdentity(db, "thr_native")!;
    expect(owner).toMatchObject({ name: "Alder", job: "keeper" });
    expect(harness.inspection.sdk.callsTo("threads.update")).toContainEqual([{ threadId: "thr_native", title: "Alder · Field notes" }]);
    expect(db.prepare("SELECT name, mandate FROM quests WHERE quest_id = ?").get(owner.questId)).toEqual({ name: "Field notes", mandate: "Write the field notes" });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("adopts only a new user-started Pi thread when the default job is Keeper", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    const primary = vi.fn(async () => ({ primaryHostId: null }));
    harness.sdk.stub("system.config", primary);
    const dispatch = (id: string, options: Partial<NonNullable<Parameters<typeof makeMessageDispatchHookContext>[0]>> = {}) =>
      harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
        thread: { ...keeper, id, status: "pending" }, requestedExecution: { providerId: "pi" },
        attempt: "start-turn", input: { text: "Start this quest" },
        initiator: "user", senderThreadId: null, origin: "app", originPluginId: null, ...options,
      }));
    await dispatch("thr_disabled");
    expect(resolveThreadIdentity(db, "thr_disabled")).toBeUndefined();
    await harness.behavior.callRpc("settings.write", { key: "defaultJob", before: "none", value: "keeper" });
    await dispatch("thr_agent", { initiator: "agent", senderThreadId: "thr_sender" });
    await dispatch("thr_fork", { thread: { ...keeper, id: "thr_fork", status: "pending", originKind: "fork" } });
    expect(resolveThreadIdentity(db, "thr_agent")).toBeUndefined();
    expect(resolveThreadIdentity(db, "thr_fork")).toBeUndefined();
    harness.sdk.stub("threads.get", async () => keeper);
    expect(await dispatch("thr_child", { thread: { ...keeper, id: "thr_child", status: "pending", parentThreadId: keeper.id } }))
      .toEqual({ action: "proceed" });
    expect(resolveThreadIdentity(db, "thr_child")).toBeUndefined();
    expect(primary).not.toHaveBeenCalled();

    await dispatch("thr_person");
    const owner = resolveThreadIdentity(db, "thr_person")!;
    expect(owner).toMatchObject({ job: "keeper", state: "current" });
    expect(readHistory(db, owner.questId, 1)[0].kind).toBe("quest-adopted");
    expect(primary).toHaveBeenCalledTimes(1);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("advises the current Keeper with the bounded pointer and house rules, not unrelated threads", async () => {
  const houseRules = "ø".repeat(500);
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId,
    agentSkillIds: ["keeper", "journal", "tavern-settings"] });
  const db = registerTavern(bb, TAVERN);
  try {
    const quest = createQuest(db, { kind: "quest", title: "Sample", shortName: "sample", mandate: "Test",
      keeper: { name: "Wren", threadId: keeper.id } }, 0);
    await harness.behavior.callRpc("settings.write", { key: "houseRules", before: "", value: houseRules });
    const selected = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread: { id: keeper.id } }));
    const pointer = selected.instructions!.split("\n\n", 1)[0];
    expect(pointer).toContain(quest.questId);
    expect(Buffer.byteLength(pointer)).toBeLessThanOrEqual(200);
    expect(selected.instructions).toContain("House rules:\n" + houseRules);
    expect(selected.skills).toContain("keeper");
    expect(selected.tools.map(({ name }) => name).sort()).toEqual(expect.arrayContaining(["tavern_close", "tavern_ledger", "tavern_plan"]));
    const other = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread: { id: "thr_other" } }));
    expect(other.skills).not.toContain("keeper");
    expect(other.tools.map(({ name }) => name)).not.toContain("tavern_plan");
    await expect(harness.behavior.callRpc("settings.write", { key: "houseRules", before: houseRules, value: houseRules + "x" })).rejects.toThrow(/1,000 bytes/);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("shares quest standing between RPC and CLI and keeps a pause tag on an open ask", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, sdk: { threads: { get: async () => keeper } } });
  const db = registerTavern(bb, TAVERN);
  try {
    const quest = createQuest(db, { kind: "quest", title: "Sample", shortName: "sample", mandate: "Test",
      keeper: { name: "Wren", threadId: keeper.id } }, 0);
    setQuestHold(db, quest.questId, true);
    db.prepare(`INSERT INTO held_acts (id, quest_id, actor_thread_id, kind, exact_act, target, approver, state)
      VALUES ('hold', ?, ?, 'production', '{}', 'example', 'user', 'waiting')`).run(quest.questId, keeper.id);
    db.prepare("INSERT INTO asks (id, quest_id, question, options, recommendation, meanwhile, held_act_id, version, answer) VALUES ('ask', ?, 'Choose', '[]', NULL, NULL, 'hold', 1, NULL)").run(quest.questId);
    const data = await harness.behavior.callRpc("quest.status", { questId: quest.questId });
    expect(data).toMatchObject([{ state: "Needs you", paused: true, openAsks: 1 }]);
    const cli = await harness.behavior.runCli(["status", "--quest", quest.questId, "--json"]);
    expect(cli.exitCode).toBe(0);
    expect(JSON.parse(cli.stdout!)).toEqual(data);
    const text = await harness.behavior.runCli(["quests"]);
    expect(text.stdout).toMatch(/Needs you \(paused\).*Sample/);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it.each(["home", "outpost"] as const)("cannot close a standing %s", async (kind) => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    createQuest(db, { kind, title: "Standing", shortName: "standing", mandate: "Always open",
      keeper: { threadId: keeper.id, name: "Wren" } }, 0);
    await expect(harness.behavior.callAgentTool("tavern_close", { ...closure, doneWhen: [] }, { threadId: keeper.id }))
      .rejects.toThrow(/Cannot close a standing/);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("writes the done-when items a started goal states, and none for a goal without them", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    harness.sdk.stub("threads.get", async ({ threadId }) => ({ ...keeper, id: threadId }));
    const start = async (threadId: string, goal: string) =>
      (await harness.behavior.callRpc("quest.start", { goal, threadId }) as { quest: { questId: string } }).quest.questId;
    const listed = await start("thr_listed", "Relay Slack threads with retries.\n\nDone when:\n- it runs 24 h in production\n- the runbook is merged");
    expect(await harness.behavior.callRpc("quest.view", { questId: listed })).toMatchObject({ plan: { changeCount: 2,
      doneWhen: [{ id: "done-1", text: "it runs 24 h in production" }, { id: "done-2", text: "the runbook is merged" }] } });
    expect(readHistory(db, listed as never, 5)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "plan-changed",
      detail: expect.objectContaining({ section: "doneWhen", reason: "Done-when taken from the goal" }) })]));
    const plain = await start("thr_plain", "Relay Slack threads with retries.");
    expect(await harness.behavior.callRpc("quest.view", { questId: plain })).toMatchObject({ plan: { changeCount: 0, doneWhen: [] } });
  } finally {
    await harness.lifecycle.dispose();
  }
});
