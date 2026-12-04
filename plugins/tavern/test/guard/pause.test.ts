import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import type { QuestId } from "../../src/core/ids.ts";
import { createQuest } from "../../src/store/quests.ts";

const text = (value: string) => ({ type: "text" as const, text: value, mentions: [] });
const threadIds = ["keeper-a", "worker-a", "keeper-b", "other"];
const statuses = new Map<string, "active" | "idle" | "stopping">();
const get = vi.fn(async ({ threadId }: { threadId: string }) => {
  const displayStatus = statuses.get(threadId) ?? "idle";
  const thread = makeThreadResponse({ id: threadId, status: displayStatus === "stopping" ? "active" : displayStatus });
  return { ...thread, runtime: { ...thread.runtime, displayStatus } };
});
const stop = vi.fn(async (_input: { threadId: string }) => ({ ok: true as const }));
let harness: ReturnType<typeof createFakePluginHost>["harness"];
let a: QuestId, b: QuestId;

beforeEach(() => {
  vi.clearAllMocks();
  for (const id of threadIds) statuses.set(id, "active");
  const host = createFakePluginHost({ pluginId: "tavern", sdk: { threads: { get, stop } } });
  harness = host.harness;
  const db = registerTavern(host.bb, TAVERN);
  const quest = (id: string) => createQuest(db, {
    kind: "quest", shortName: id, title: id, mandate: "Check pause", keeper: { name: id, threadId: id },
  }, 0).questId;
  a = quest("keeper-a");
  b = quest("keeper-b");
  db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES ('worker-a', ?, 'smith', 'Worker', 'fixture', 'working')")
    .run(a);
});

afterEach(() => harness.lifecycle.dispose());

const user = { initiator: "user", senderThreadId: null, origin: null, originPluginId: null } as const;
const agent = { ...user, initiator: "agent", senderThreadId: "other" } as const;
const dispatch = (
  threadId: string, value: string, sender: Partial<NonNullable<Parameters<typeof makeMessageDispatchHookContext>[0]>> = {},
  queuedMessages: ReturnType<typeof makeQueueEntry>[] = [],
) => harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
  ...user, ...sender, thread: { id: threadId }, input: { text: value, blocks: [text(value)] }, queuedMessages,
  requestedExecution: { providerId: "other-provider" },
}));
const rpc = (name: string, questId?: QuestId) => harness.behavior.callRpc(`pause.${name}`, questId ? { questId } : {});

it("holds only registered Tavern threads and reports stopping until BB confirms", async () => {
  expect(await rpc("pause")).toMatchObject({
    label: "Pausing · 3 stopping", stopping: ["keeper-a", "keeper-b", "worker-a"], heldThreads: 3,
  });
  expect(stop.mock.calls.map(([input]) => input.threadId).sort()).toEqual(["keeper-a", "keeper-b", "worker-a"]);
  expect(await dispatch("keeper-a", "queued", { attempt: "join-turn" }))
    .toMatchObject({ action: "wait", reason: /Pause all/ });
  expect(await dispatch("other", "unrelated")).toEqual({ action: "proceed" });
  statuses.set("keeper-a", "stopping");
  statuses.set("worker-a", "idle");
  statuses.set("keeper-b", "idle");
  expect(await rpc("status")).toMatchObject({ label: "Pausing · 1 stopping", stopping: ["keeper-a"] });
  await expect(rpc("resume")).rejects.toThrow(/still stopping/i);
  statuses.set("keeper-a", "idle");
  expect(await rpc("status")).toMatchObject({
    label: /^Paused /, stopping: [], detail: /3 Tavern threads.*does not undo/i,
  });
});

it("holds only the selected quest and Resume all never lifts its own hold", async () => {
  expect(await rpc("pause", a)).toMatchObject({ stopping: ["keeper-a", "worker-a"], heldThreads: 2 });
  expect(stop.mock.calls.map(([input]) => input.threadId).sort()).toEqual(["keeper-a", "worker-a"]);
  expect(await dispatch("worker-a", "quest work", agent)).toMatchObject({ action: "wait", reason: /quest is paused/ });
  expect(await dispatch("keeper-b", "other quest")).toEqual({ action: "proceed" });
  await rpc("pause");
  for (const id of threadIds) statuses.set(id, "idle");
  await rpc("resume");
  expect(await rpc("status", a)).toMatchObject({ global: null, quest: { since: expect.any(Number) } });
  expect(await rpc("status", b)).toMatchObject({ global: null, quest: null });
  expect(await dispatch("keeper-a", "still held")).toMatchObject({ action: "wait" });
  expect(await dispatch("keeper-b", "released")).toEqual({ action: "proceed" });
  expect(await dispatch("keeper-a", "Resume quest")).toEqual({ action: "proceed" });
  expect(await rpc("status", a)).toMatchObject({ global: null, quest: null });
});

it("does not let simultaneous resumes release a turn BB has not stopped", async () => {
  await rpc("pause", a);
  statuses.set("worker-a", "idle");
  statuses.set("keeper-b", "idle");
  await rpc("pause");
  const results = await Promise.allSettled([rpc("resume", a), rpc("resume")]);
  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  expect(await dispatch("keeper-a", "still held")).toMatchObject({ action: "wait" });
  expect(await rpc("status", a)).toMatchObject({ stopping: ["keeper-a"] });
});

it("rejects agent resumes but permits agent pause and a typed global resume", async () => {
  const cli = (argv: string[]) => harness.behavior.runCli(argv, { threadId: "other" });
  expect(await cli(["pause"])).toMatchObject({ exitCode: 0 });
  for (const id of threadIds) statuses.set(id, "idle");
  expect(await cli(["resume"])).toMatchObject({ exitCode: 1, stderr: /only you/i });
  await expect(harness.behavior.callRpc("pause.resume", {}, {
    experimental_caller: { kind: "plugin", pluginId: "test-caller" },
  })).rejects.toThrow(/only you/i);
  expect(await dispatch("keeper-a", "Resume all", agent)).toMatchObject({ action: "wait" });
  expect(await dispatch("keeper-a", "Resume all", { originPluginId: "test-caller" })).toMatchObject({ action: "wait" });
  expect(await dispatch("keeper-a", "Resume all", user, [makeQueueEntry({
    ...user, createdAt: 1, content: [text("Resume all")],
  })])).toMatchObject({ action: "wait" });
  expect(await dispatch("keeper-a", "Resume all")).toEqual({ action: "proceed" });
  expect(await rpc("status")).toMatchObject({ global: null, stopping: [] });
  const service = harness.behavior.runService("outbox");
  try {
    await vi.waitFor(() => expect(harness.inspection.recheckCount).toBe(1));
  } finally {
    service.controller.abort();
    await service.done;
  }
});
