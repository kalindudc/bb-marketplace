import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { enqueueWake, readDelivery } from "../../src/store/outbox.ts";
import { readSlot } from "../../src/store/slots.ts";

const old = makeThreadResponse({ id: "thr_old", projectId: "proj_test", environmentId: "env_test", providerId: "pi" });
const next = makeThreadResponse({ ...old, id: "thr_new", originPluginId: TAVERN.pluginId, status: "pending" });

function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, agentSkillIds: ["journal", "keeper", "tavern-settings"] });
  const db = registerTavern(bb, TAVERN);
  const { questId } = createQuest(db, { kind: "quest", title: "Q", shortName: "q", mandate: "Do it", keeper: { name: "Wren", threadId: old.id } }, 0);
  harness.sdk.stub("threads.get", async ({ threadId }) => threadId === old.id ? old : next);
  harness.sdk.stub("system.config", async () => ({ primaryHostId: null }));
  harness.sdk.stub("threads.spawn", async () => next);
  harness.sdk.stub("threads.stop", async () => ({ ok: true }));
  const hook = harness.inspection.registrations.hooks["message.dispatch"]!;
  const dispatch = (thread: typeof old, text: string, queuedMessages: ReturnType<typeof makeQueueEntry>[] = []) => hook(makeMessageDispatchHookContext({
    thread, queuedMessages, initiator: "user", senderThreadId: null, origin: "app", originPluginId: null, input: { text }, attempt: "start-turn", requestedExecution: { providerId: "pi" }, experimental_submission: null,
  }));
  return { bb, db, harness, questId, dispatch };
}

it("R1: a former Keeper gets the redirect and forwards each typed message once", async () => {
  const { db, harness, questId, dispatch } = setup();
  try {
    await harness.behavior.callRpc("quest.replaceKeeper", { questId, reason: "Context spent" });
    expect(readSlot(db, questId)?.threadId).toBe(next.id);
    const text = "Also fix the README while you are at it";
    expect(await dispatch(old, text)).toMatchObject({ action: "wait" });
    const row = makeQueueEntry({ id: "typed-once", threadId: old.id, initiator: "user", senderThreadId: null,
      originPluginId: null, createdAt: Date.now(), content: [{ type: "text", text, mentions: [] }] });
    for (let i = 0; i < 2; i++) await dispatch(old, text, [row]);
    expect(db.prepare("SELECT target_thread_id, kind, payload FROM outbox").all()).toEqual([
      { target_thread_id: null, kind: "ask-message", payload: expect.stringMatching(/approves nothing.*Also fix the README/) },
    ]);
    expect(db.prepare("SELECT COUNT(*) FROM typed_messages WHERE thread_id = ?").pluck().get(old.id)).toBe(0);
    const config = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread: { ...old } as never }));
    expect(config.tools.map(t => t.name)).toEqual(["journal"]);
    expect(config.instructions).toMatch(/no longer hold.*thr_new.*Do not change files.*write.*thr_new/);
  } finally { await harness.lifecycle.dispose(); }
});

it("R2: a replacement during Pause all keeps the new Keeper's first turn and every wake held until resume", async () => {
  const { db, harness, questId, dispatch } = setup();
  try {
    await harness.behavior.callRpc("pause.pause", {});
    expect(JSON.stringify(await harness.behavior.callRpc("pause.status", {}))).toMatch(/paus/i);
    enqueueWake(db, { id: "due", questId, threadId: old.id, kind: "tell", event: "Due" }, 0);
    await harness.behavior.callRpc("quest.replaceKeeper", { questId, reason: "Context spent" });
    expect(readDelivery(db, "due")).toMatchObject({ threadId: null, state: "pending" });
    const send = vi.fn();
    harness.sdk.stub("threads.send", send);
    harness.sdk.stub("threads.update", async () => next);
    const controller = new AbortController();
    const background = harness.inspection.registrations.services.find(({ name }) => name === "outbox")!;
    const running = background.start(controller.signal);
    await new Promise(r => setTimeout(r, 200));
    controller.abort(); await running;
    expect(send).not.toHaveBeenCalled();
    const first = await dispatch(next, `You hold Tavern quest ${questId}. Read its ledger for current decisions and open work.`);
    expect(first.action).toBe("wait");
    expect(JSON.stringify(first)).not.toContain("moving the quest");
    expect(db.prepare("SELECT prepared FROM keeper_handoffs").pluck().get()).toBe(1);
  } finally { await harness.lifecycle.dispose(); }
});

it("E8: refuses a second replacement before spawning, both during spawn and during handoff", async () => {
  const { harness, questId } = setup();
  const replace = () => harness.behavior.callRpc("quest.replaceKeeper", { questId, reason: "Context spent" });
  const refused = () => expect(replace()).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("handoff in progress") });
  const spawn = vi.fn(async () => next);
  try {
    let finish!: (value: typeof next) => void;
    spawn.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    harness.sdk.stub("threads.spawn", spawn);
    const first = replace();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
    try { await refused(); } finally { finish(next); await first; }
    await refused();
    expect(spawn).toHaveBeenCalledTimes(1);
  } finally { await harness.lifecycle.dispose(); }
});

it("refuses replacement on a closed quest and stops a spawned Keeper if the quest closes during spawn", async () => {
  const { db, harness, questId } = setup();
  const replace = () => harness.behavior.callRpc("quest.replaceKeeper", { questId, reason: "Context spent" });
  const state = (value: string) => db.prepare("UPDATE quests SET state = ? WHERE quest_id = ?").run(value, questId);
  const refused = () => expect(replace()).rejects.toMatchObject({ code: "conflict", message: "Reopen the quest first" });
  const spawn = vi.fn(async () => { state("closed"); return next; });
  const stop = vi.fn(async () => ({ ok: true }));
  harness.sdk.stub("threads.spawn", spawn);
  harness.sdk.stub("threads.stop", stop);
  try {
    state("closed");
    await refused();
    expect(spawn).not.toHaveBeenCalled();
    state("open");
    await refused();
    expect(stop).toHaveBeenCalledExactlyOnceWith({ threadId: next.id });
    expect(readSlot(db, questId)?.threadId).toBe(old.id);
  } finally { await harness.lifecycle.dispose(); }
});
