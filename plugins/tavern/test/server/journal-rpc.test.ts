import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { TAVERN } from "../../src/plugin-id.ts";
import { registerTavern } from "../../server.ts";

const threadId = "thr_journal";
const parent = "000001";
const step = "000002";
const another = "000003";

it("drives all notebook edits through the client RPC and shows their effects and history", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    registerTavern(bb, TAVERN);
    const edit = async (action: string, fields = {}) => {
      await expect(harness.behavior.callRpc("journal.edit", { threadId, action, ...fields })).resolves.toEqual({ historyId: expect.any(Number) });
    };
    const get = () => harness.behavior.callRpc("journal.get", { threadId });
    const entry = (value: object) => expect(get()).resolves.toMatchObject({ entries: expect.arrayContaining([expect.objectContaining(value)]) });
    await edit("add", { text: "Proof" });
    await entry({ id: parent, text: "Proof", parent: null, addedByUser: true });
    await edit("add", { text: "Check", parent });
    await entry({ id: step, text: "Check", parent });
    await edit("update", { id: step, text: "Run the check" });
    await entry({ id: step, text: "Run the check" });
    await edit("start", { id: step });
    await expect(get()).resolves.toMatchObject({ next: { id: step, status: "doing" } });
    await edit("block", { id: step, text: "Waiting for CI" });
    await entry({ id: step, status: "blocked", notes: expect.stringContaining("Blocked: Waiting for CI") });
    await edit("note", { id: step, text: "CI returned" });
    await entry({ id: step, notes: expect.stringContaining("CI returned") });
    await expect(harness.behavior.callRpc("journal.edit", { threadId, action: "done", id: parent })).rejects.toThrow(/Finish step/);
    await edit("done", { id: step });
    await entry({ id: step, status: "done", doneAt: expect.any(Number) });
    await edit("done", { id: parent });
    await edit("reopen", { id: step });
    await expect(get()).resolves.toMatchObject({ done: 0, total: 2 });
    await edit("add", { text: "Another check" });
    await edit("move", { id: step, parent: null, before: another });
    await expect(get()).resolves.toMatchObject({ entries: [{ id: parent }, { id: step, parent: null }, { id: another }] });
    await edit("delete", { id: step });
    await expect(get()).resolves.toMatchObject({ total: 2, canUndo: true, canRedo: false });
    await edit("undo");
    await expect(get()).resolves.toMatchObject({ total: 3, canRedo: true });
    await edit("redo");
    await expect(get()).resolves.toMatchObject({ total: 2, canRedo: false });
    await edit("done", { id: parent });
    await edit("clear");
    await expect(get()).resolves.toMatchObject({ total: 1, entries: [{ id: another }], history: expect.arrayContaining([
      expect.objectContaining({ action: "undo", entryIds: [step], actor: "user" }),
      expect.objectContaining({ action: "redo", entryIds: [step], actor: "user" }),
      expect.objectContaining({ action: "clear", entryIds: [parent], actor: "user" }),
    ]) });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("returns only progress and up to three actionable rows for the card", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    registerTavern(bb, TAVERN);
    for (const text of ["Done", "First", "Current", "After", "Outside preview"]) {
      await harness.behavior.callRpc("journal.edit", { threadId, action: "add", text });
    }
    await harness.behavior.callRpc("journal.edit", { threadId, action: "done", id: parent });
    await harness.behavior.callRpc("journal.edit", { threadId, action: "start", id: another });
    expect(await harness.behavior.callRpc("journal.preview", { threadId })).toEqual({
      done: 1, total: 5, blocked: 0, readOnly: false,
      entries: [
        { id: another, text: "Current", status: "doing" },
        { id: step, text: "First", status: "todo" },
        { id: "000004", text: "After", status: "todo" },
      ],
    });
  } finally { await harness.lifecycle.dispose(); }
});

it("refuses plugin callers, malformed client edits and attempts to set verdicts", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    registerTavern(bb, TAVERN);
    await expect(harness.behavior.callRpc("journal.edit", { threadId, action: "add", text: "Private" },
      { experimental_caller: { kind: "plugin", pluginId: "other" } })).rejects.toMatchObject({ code: "forbidden" });
    for (const input of [
      { action: "verdict", id: parent, status: "verified" },
      { action: "clear", all: true },
      { action: "add", text: "delegated", owner: "thr_another" },
      { action: "block", id: parent },
      { action: "redo", id: parent },
    ]) {
      await expect(harness.behavior.callRpc("journal.edit", { threadId, ...input })).rejects.toThrow();
    }
    await expect(harness.behavior.callRpc("journal.get", { threadId, summary: true }))
      .resolves.toEqual({ done: 0, total: 0, blocked: 0, entries: [] });
  } finally {
    await harness.lifecycle.dispose();
  }
});
