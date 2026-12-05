import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { enqueueWake, readDelivery } from "../../src/store/outbox.ts";
import { readHistory } from "../../src/store/history.ts";
import { readSlot } from "../../src/store/slots.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";

const old = makeThreadResponse({ id: "thr_old", projectId: "proj_test", environmentId: "env_test", providerId: "pi" });
const next = makeThreadResponse({ ...old, id: "thr_new", originPluginId: TAVERN.pluginId, status: "pending" });
const worker = makeThreadResponse({ ...old, id: "thr_worker", parentThreadId: old.id });

function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  const quest = createQuest(db, { kind: "quest", title: "Check the build", shortName: "check", mandate: "Build and verify",
    keeper: { name: "Wren", threadId: old.id } }, 0);
  const { questId } = quest;
  const call = (tool: string, args: object, threadId = old.id) => harness.behavior.callAgentTool(tool, args, { threadId });
  const replace = () => harness.behavior.callRpc("quest.replaceKeeper", { questId, reason: "Context spent" });
  const dispatch = (submission?: Parameters<typeof bb.sdk.threads.spawn>[0]["pluginSubmission"], text = "") =>
    harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread: next, input: { text }, attempt: "start-turn", requestedExecution: { providerId: "pi" },
      experimental_submission: submission ?? null,
    }));
  harness.sdk.stub("threads.get", async ({ threadId }) => threadId === old.id ? old : worker);
  harness.sdk.stub("system.config", async () => ({ primaryHostId: null }));
  return { bb, db, harness, questId, call, replace, dispatch };
}

const askDraft = { question: "Which route?", why: "Time and quality trade off", options: [
  { label: "Direct", detail: "One check" }, { label: "Careful", detail: "Two checks" },
], recommendation: 1, meanwhile: "Read the results" };

it("preserves the quest, holds dispatch until workers move, and routes a concurrent answer to the new Keeper", async () => {
  const { bb, db, harness, questId, call, replace, dispatch } = setup();
  try {
    await call("tavern_plan", { basedOn: 0, section: "doneWhen", id: "tests", text: "Tests passed" });
    await call("tavern_plan", { basedOn: 1, section: "notes", id: "note", text: "Rerun review" });
    await call("journal", { action: "add", text: "Former open work" });
    insertWorker(db, { questId, threadId: worker.id, name: "Smith", job: "smith", family: "fixture", brief: "Build" });
    insertWorker(db, { questId, threadId: "thr_released", name: "Ranger", job: "ranger", family: "fixture", brief: "Read" });
    db.prepare("UPDATE workers SET state = 'released' WHERE thread_id = 'thr_released'").run();
    await call("tavern_ask", { action: "ask", draft: askDraft });
    const open = await harness.behavior.callRpc("ask.list", { questId }) as { id: string; version: number }[];
    const ask = open[0];
    enqueueWake(db, { id: "due", questId, threadId: old.id, kind: "tell", event: "Due delivery" }, 0);
    const spawn = vi.fn(async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
      expect(input).toMatchObject({ title: expect.stringMatching(/^\S+ · Check the build$/), projectId: old.projectId,
        environment: { type: "reuse", environmentId: old.environmentId } });
      expect(input.prompt).toContain(", taking over from Wren. Read the quest ledger for current decisions and open work.");
      expect(input.prompt).not.toMatch(/(?:qst|thr)_/);
      expect(input.prompt).toContain("Former open work");
      expect(input.prompt).toContain("Tests passed");
      expect(input.prompt).toContain("Rerun review");
      expect(input.prompt).toContain("Which route?");
      expect(input.prompt).toContain("Workers:");
      expect(Buffer.byteLength(input.prompt!)).toBeLessThanOrEqual(6_000);
      expect(await dispatch(input.pluginSubmission)).toMatchObject({ action: "wait" });
      expect(readSlot(db, questId)?.threadId).toBe(old.id);
      await harness.behavior.callRpc("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option: 2 } });
      return next;
    });
    harness.sdk.stub("threads.spawn", spawn);
    const effects: string[] = [];
    harness.sdk.stub("threads.stop", async ({ threadId }) => { effects.push(`stop:${threadId}`); return { ok: true }; });
    harness.sdk.stub("threads.update", async ({ threadId, parentThreadId }) => {
      effects.push(`move:${threadId}:${parentThreadId}`);
      return { ...worker, parentThreadId: parentThreadId! };
    });
    const replacement = await replace() as { name: string };
    expect(replacement).toMatchObject({ questId, threadId: next.id, revision: 2 });
    expect(replacement.name).not.toBe("Wren");
    expect(spawn.mock.calls[0][0].prompt).toContain(`You are ${replacement.name}, Keeper of “Check the build”`);
    expect(readDelivery(db, "due")).toMatchObject({ threadId: null, state: "pending" });
    expect(readHistory(db, questId, 1)[0]).toMatchObject({ kind: "keeper-replaced", detail: { reason: "Context spent" } });
    const send = vi.fn<BbPluginApiSend>().mockResolvedValue({ ok: true, delivery: "sent", messageSequence: 1 });
    await sweepOutbox(db, send, TAVERN);
    expect(send).not.toHaveBeenCalled();
    expect(await dispatch()).toMatchObject({ action: "wait" });
    harness.sdk.stub("threads.send", send);
    const controller = new AbortController();
    const background = harness.inspection.registrations.services.find(({ name }) => name === "outbox");
    const running = background!.start(controller.signal);
    try {
      await vi.waitFor(() => expect(effects).toEqual([`stop:${old.id}`, `move:${worker.id}:${next.id}`]));
      expect(send).not.toHaveBeenCalled();
      expect(await dispatch()).toMatchObject({ action: "wait" });
      expect(await dispatch(undefined, spawn.mock.calls[0][0].prompt)).toEqual({ action: "proceed" });
      expect(await dispatch(undefined, `You hold Tavern quest ${questId}. Read its ledger for current decisions and open work.`)).toEqual({ action: "proceed" });
      await harness.behavior.emitThreadEvent("thread.active", { thread: next });
      await sweepOutbox(db, send, TAVERN);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].input).toMatchObject([
        { text: expect.stringContaining("Due delivery"), visibility: "agent-only" },
        { text: expect.stringContaining("Careful"), visibility: "agent-only" },
      ]);
    } finally {
      controller.abort();
      await running;
    }
    expect(effects).toEqual([`stop:${old.id}`, `move:${worker.id}:${next.id}`]);
    expect(await dispatch()).toEqual({ action: "proceed" });
    for (const [delivery] of send.mock.calls) expect(delivery.threadId).toBe(next.id);
    expect(JSON.stringify(send.mock.calls)).toContain("Careful");
    expect(await call("tavern_ledger", { section: "asks" }, next.id)).toContain("Careful");
    expect(spawn).toHaveBeenCalledTimes(1);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("reserves a handoff name until the replacement thread is bound", async () => {
  const { bb, db, harness, replace } = setup();
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    const other = createQuest(db, { kind: "quest", title: "Another quest", mandate: "Verify the report",
      keeper: { name: "Cove", threadId: "thr_other" }, projectId: "proj_test" }, 0);
    let otherName: string;
    harness.sdk.stub("threads.spawn", async ({ title }: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
      if (title?.endsWith(` · ${other.name}`)) return { ...next, id: "thr_other_next" };
      const handoff = await harness.behavior.callRpc("quest.replaceKeeper", { questId: other.questId, reason: "Context spent" }) as { name: string };
      otherName = handoff.name;
      return next;
    });
    await expect(replace()).resolves.toMatchObject({ name: "Alder" });
    expect(otherName!).toBe("Basalt");
  } finally {
    random.mockRestore();
    await harness.lifecycle.dispose();
  }
});

type BbPluginApiSend = import("@get-bb/plugin-sdk").BbPluginApi["sdk"]["threads"]["send"];

it("refuses non-client RPC and scoped CLI, and names the current holder on every cached Keeper tool", async () => {
  const { db, harness, questId, call } = setup();
  try {
    await expect(harness.behavior.callRpc("quest.replaceKeeper", { questId, reason: "No" }, {
      experimental_caller: { kind: "plugin", pluginId: "other" },
    })).rejects.toThrow(/Tavern client/);
    const scoped = await harness.behavior.runCli(["replace", questId, "--reason", "No"], { threadId: "thr_agent" });
    expect(scoped.exitCode).not.toBe(0);
    expect(scoped.stderr?.trim()).toMatch(/^[^\n]*outside an agent thread[^\n]*$/);
    harness.sdk.stub("threads.spawn", async () => next);
    expect((await harness.behavior.runCli(["replace", questId, "--reason", "Yes"])).exitCode).toBe(0);
    expect(readSlot(db, questId)?.revision).toBe(2);
    const cases = {
      ask: { action: "ask", draft: askDraft },
      close: { summary: "Done", doneWhen: [], notDone: "None" },
      grant: { id: "a-hold" }, hire: { job: "smith", brief: "Make it" }, ledger: {},
      plan: { basedOn: 0, section: "notes", id: "x", text: "note" }, release: { threadId: worker.id },
      report: { status: "done", summary: "Done" }, tell: { threadId: worker.id, message: "Work" },
    };
    for (const [name, input] of Object.entries(cases)) {
      await expect(call(`tavern_${name}`, input)).rejects.toThrow(/^You no longer hold this quest\. The current Keeper is thr_new\.$/);
    }
    expect(await call("journal", { action: "list" })).toBeDefined();
  } finally {
    await harness.lifecycle.dispose();
  }
});
