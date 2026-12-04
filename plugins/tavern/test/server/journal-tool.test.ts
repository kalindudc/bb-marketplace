import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";

const threadId = "thr_writer";
const owner = "thr_owner";
const evidence = [{ kind: "command", ref: "npm test", exitCode: 0 }];

it("runs all journal actions in the caller's thread and returns progress after each write", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    registerTavern(bb, TAVERN);
    const invoke = async (action: string, fields = {}) => {
      const result = await harness.behavior.callAgentTool("journal", { action, ...fields }, { threadId });
      expect(typeof result, JSON.stringify(result)).toBe("string");
      return JSON.parse(result as string);
    };
    const { id: parent } = await invoke("add", { text: "parent" });
    const { id } = await invoke("add", { text: "step", parent });
    expect(await invoke("start", { id })).toMatchObject({ progress: { next: { id, status: "doing" } } });
    expect(await invoke("block", { id, text: "missing input" })).toMatchObject({ progress: { blocked: 1 } });
    await invoke("note", { id, text: "input arrived" });
    await invoke("update", { id, text: "revised step" });
    await invoke("move", { id, parent: null, before: parent });
    expect((await invoke("list")).entries.map((e: { id: string }) => e.id)).toEqual([id, parent]);
    expect(await invoke("done", { id, evidence })).toMatchObject({ progress: { done: 1, total: 2 } });
    expect(await invoke("get", { id })).toMatchObject({ entry: { id, evidence, text: "revised step", parent: null } });
    expect(await invoke("clear")).toMatchObject({ progress: { total: 1, done: 0 } });
    expect(await invoke("undo")).toMatchObject({ progress: { total: 2, done: 1 } });
    expect(await invoke("reopen", { id })).toMatchObject({ progress: { total: 2, done: 0 } });
    expect(await invoke("delete", { id })).toMatchObject({ progress: { total: 1 } });
    expect(await invoke("clear", { all: true })).toMatchObject({ progress: { total: 0, next: null } });
    expect(await harness.behavior.callAgentTool("journal", { action: "list" }, { threadId: "other" }))
      .toBe(JSON.stringify({ progress: { done: 0, total: 0, blocked: 0, next: null }, entries: [] }));
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("gives a usable fix instead of accepting an invalid action payload, and never allows a direct verdict", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    registerTavern(bb, TAVERN);
    const call = (input: unknown) => harness.behavior.callAgentTool("journal", input, { threadId });
    await expect(call({ action: "verified", id: "1" })).rejects.toThrow();
    await expect(call({ action: "add", text: "private text", threadId: "other" })).rejects.toThrow();
    for (const [input, fix] of [
      [{ action: "block", id: "1" }, "Provide text for block"],
      [{ action: "done", id: "1" }, "Use list"],
      [{ action: "undo" }, "Nothing to undo"],
      [{ action: "add", text: "x".repeat(501) }, "500 characters"],
      [{ action: "reopen", id: "1", evidence }, "Remove evidence"],
    ] as const) {
      expect(await call(input)).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining(fix) }] });
    }
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("reports progress without disclosing entry bodies on a summary read, and supports an explicit CLI thread", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    registerTavern(bb, TAVERN);
    await harness.behavior.callAgentTool("journal", { action: "add", text: "Read\u001b[31m the list" }, { threadId });
    await expect(harness.behavior.callRpc("journal.get", { threadId, summary: true }))
      .resolves.toEqual({ done: 0, total: 1, blocked: 0, entries: [] });
    const render = (args: string[], caller?: string) => harness.behavior.runCli(["journal", ...args], { threadId: caller });
    const current = await render([], threadId);
    expect(current.stdout).toContain("0 of 1 complete");
    expect(current.stdout).not.toContain("\u001b");
    await expect(render(["--thread", threadId])).resolves.toEqual(current);
    await expect(render(["--thread", "thr_other"], threadId)).resolves.toMatchObject({ stdout: "0 of 0 complete, 0 blocked" });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("passively tracks owner activity, keeps archive read-only, and removes deleted journals", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: TAVERN.pluginId,
    sdk: { threads: { get: async () => makeThreadResponse({ id: owner, status: "idle", updatedAt: 12 }) } },
  });
  try {
    registerTavern(bb, TAVERN);
    const thread = makeThreadResponse({ id: threadId });
    const added = await harness.behavior.callAgentTool("journal", { action: "add", owner, text: "delegated" }, { threadId });
    expect(typeof added, JSON.stringify(added)).toBe("string");
    const get = () => harness.behavior.callRpc("journal.get", { threadId });
    const idleMark = (time: number | null) => expect(get()).resolves.toMatchObject({ entries: [{ owner, ownerIdleSince: time }] });
    await idleMark(12);
    await harness.behavior.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: owner, status: "active" }) });
    await idleMark(null);
    await harness.behavior.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: owner, status: "idle", updatedAt: 15 }), lastAssistantText: null });
    await idleMark(15);
    await harness.behavior.emitThreadEvent("thread.archived", { thread });
    expect(await harness.behavior.callAgentTool("journal", { action: "undo" }, { threadId })).toMatchObject({ isError: true });
    await harness.behavior.emitThreadEvent("thread.deleted", { thread });
    expect(await get()).toMatchObject({ entries: [] });
  } finally {
    await harness.lifecycle.dispose();
  }
});
