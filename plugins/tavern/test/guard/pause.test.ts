import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import type { QuestId } from "../../src/core/ids.ts";
import { createQuest } from "../../src/store/quests.ts";

const text = (value: string) => ({ type: "text" as const, text: value, mentions: [] });
const threadIds = ["keeper-a", "worker-a", "keeper-b", "other"];
const parents = new Map<string, string>();
const statuses = new Map<string, "active" | "idle" | "stopping">();
const get = vi.fn(async ({ threadId }: { threadId: string }) => {
  const displayStatus = statuses.get(threadId) ?? "idle";
  const thread = makeThreadResponse({ id: threadId, parentThreadId: parents.get(threadId) ?? null, status: displayStatus === "stopping" ? "active" : displayStatus });
  return { ...thread, runtime: { ...thread.runtime, displayStatus } };
});
const stop = vi.fn(async (_input: { threadId: string }) => ({ ok: true as const }));
let harness: ReturnType<typeof createFakePluginHost>["harness"];
let a: QuestId, b: QuestId;
let root: string;

beforeEach(() => {
  vi.clearAllMocks();
  parents.clear();
  root = mkdtempSync(join(tmpdir(), "tavern-pause-"));
  for (const id of threadIds) statuses.set(id, "active");
  const host = createFakePluginHost({ pluginId: "tavern", dataDir: root, sdk: { threads: { get, stop } } });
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

afterEach(async () => {
  await harness.lifecycle.dispose();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const user = { initiator: "user", senderThreadId: null, origin: null, originPluginId: null } as const;
const agent = { ...user, initiator: "agent", senderThreadId: "other" } as const;
const dispatch = (
  threadId: string, value: string, sender: Partial<NonNullable<Parameters<typeof makeMessageDispatchHookContext>[0]>> = {},
  queuedMessages: ReturnType<typeof makeQueueEntry>[] = [],
) => harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
  ...user, ...sender, thread: sender.thread ?? { id: threadId }, input: { text: value, blocks: [text(value)] }, queuedMessages,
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

it("holds and stops descendants of a Keeper or worker, without holding unrelated descendants", async () => {
  const sub = "thr_child", grandchild = "thr_gc2", other = "thr_other_child";
  parents.set(sub, "worker-a");
  for (const id of [sub, grandchild, other]) statuses.set(id, "active");
  expect(await dispatch(grandchild, "work", { thread: makeThreadResponse({ id: grandchild, parentThreadId: sub }) }))
    .toEqual({ action: "proceed" });
  expect(await rpc("pause", a)).toMatchObject({ stopping: ["keeper-a", sub, grandchild, "worker-a"].sort() });
  expect(await dispatch(grandchild, "work again")).toMatchObject({ action: "wait", reason: /quest is paused/ });
  expect(stop).toHaveBeenCalledWith({ threadId: sub });
  expect(stop).toHaveBeenCalledWith({ threadId: grandchild });
  expect(await dispatch(other, "unrelated", { thread: makeThreadResponse({ id: other, parentThreadId: "other" }) }))
    .toEqual({ action: "proceed" });
});

it("names an unconfirmed thread and lets the client resume a stuck pause after the timeout", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  await rpc("pause", a);
  statuses.set("worker-a", "idle");
  get.mockRejectedValueOnce(new Error("Unavailable"));
  await expect(rpc("resume", a)).rejects.toThrow(/still stopping.*keeper-a/i);
  clock.mockReturnValue(now + 600_000);
  get.mockRejectedValueOnce(new Error("Unavailable"));
  expect(await rpc("resume", a)).toMatchObject({ quest: null, detail: expect.stringContaining("keeper-a") });
  expect(await dispatch("keeper-a", "released")).toMatchObject({ action: "proceed" });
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
