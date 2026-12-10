import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerTavern } from "../../server.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { expect, it } from "vitest";
import { WORKER_JOBS } from "../../src/core/jobs.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createToolRegistry } from "../../src/server/tools/registry.ts";
import { registerLedgerTool } from "../../src/server/tools/tavern-ledger.ts";

const sections = (role: Parameters<ReturnType<typeof createToolRegistry>["forRole"]>[0]) => {
  const registry = createToolRegistry(TAVERN);
  registerLedgerTool(registry);
  const schema = registry.forRole(role).find(tool => tool.name === "tavern_ledger")!.parameters as { properties: { section: { enum: string[] } } };
  return schema.properties.section.enum;
};

it("offers each worker only the ledger sections it may read", () => {
  for (const job of WORKER_JOBS) expect(sections(job)).toEqual(["plan", "asks", "held", "wakes", "charter", "work", "forge", "notes"]);
  expect(sections("questKeeper")).toEqual(expect.arrayContaining(["history", "workers", "verdicts", "charter", "progress"]));
  expect(sections("homeKeeper")).toEqual(["standing", "plan", "notes", "charter", "ravens", "held", "wakes", "history", "work", "progress", "forge"]);
});

it("lists readable work items when no forge query is given, keeping filters and quest scope", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    const db = registerTavern(bb, TAVERN);
    const make = (kind: "home" | "quest", threadId: string) =>
      createQuest(db, { kind, title: "Example", mandate: "Test", keeper: { threadId, name: "Wren" } }, 0);
    make("home", "thr_home");
    const { questId } = make("quest", "thr_keeper");
    make("quest", "thr_other");
    insertWorker(db, { threadId: "thr_worker", questId, name: "Finch", job: "smith", family: "test", brief: "Build" });
    const call = (threadId: string, tool: string, input: object) => harness.behavior.callAgentTool(`tavern_${tool}`, input, { threadId });
    const plan = (threadId: string, id: string, owner?: string) =>
      call(threadId, "work", { action: "plan", items: [{ id, title: "Example work", track: "Build", owner }] });
    await plan("thr_keeper", "W1", "thr_worker");
    await plan("thr_keeper", "W2");
    await plan("thr_other", "W3");
    const ledger = async (threadId: string, input: object) => JSON.parse(await call(threadId, "ledger", input) as string);
    const local = await ledger("thr_keeper", { section: "forge", track: "Build" });
    expect(local).toMatchObject({ section: "work", total: 2, nextOffset: null, items: [{ id: "W2" }, { id: "W1" }] });
    expect(await ledger("thr_worker", { section: "forge" })).toMatchObject({ total: 1, items: [{ id: "W1" }] });
    expect(await ledger("thr_home", { section: "forge", questId, track: "Build" })).toEqual(local);
    expect(await ledger("thr_keeper", { section: "forge", query: "W1" })).toMatchObject({ section: "forge" });
    await expect(ledger("thr_worker", { section: "forge", query: "W2" })).rejects.toThrow(/work item ID/);
    await expect(ledger("thr_home", { section: "forge" })).rejects.toThrow(/section.*standing.*questId/i);
    await expect(ledger("thr_home", { section: "held", questId })).rejects.toThrow(/held.*omit questId/i);
    await expect(ledger("thr_home", { section: "asks" })).rejects.toThrow(/section.*standing.*questId/i);
  } finally { await harness.lifecycle.dispose(); }
});
