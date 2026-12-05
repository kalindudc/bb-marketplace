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
});
