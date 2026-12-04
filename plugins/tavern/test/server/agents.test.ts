import { createFakePluginHost, makePluginAgentConfigurationContext } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { TAVERN } from "../../src/plugin-id.ts";
import { registerAgentConfiguration } from "../../src/server/agents.ts";
import type { ThreadIdentity } from "../../src/server/identity.ts";
import { registerTavernTools } from "../../src/server/tools/registry.ts";

const scope = { questId: "qst_example", questKind: "quest" } as const;
const keeper = { ...scope, job: "keeper", revision: 1, state: "current" } as const;

it.each<[string, ThreadIdentity | undefined, string[]]>([
  ["plain", undefined, ["journal"]],
  ["Keeper", keeper, ["journal", "tavern_ask", "tavern_close", "tavern_grant", "tavern_ledger", "tavern_plan"]],
  ["home Keeper", { ...keeper, questKind: "home" }, ["journal", "tavern_grant"]],
  ["fenced Keeper", { ...keeper, state: "fenced" }, ["journal"]],
  ["child thread of a Keeper", { ...scope, job: "descendant", rootThreadId: "thr_keeper", state: "current" } as ThreadIdentity, ["journal"]],
  ...(["warden", "smith", "ranger", "wanderer"] as const).map(
    (job): [string, ThreadIdentity, string[]] => [job, { ...scope, job }, ["journal", "tavern_grant"]],
  ),
])("selects only the declared tools and skill for %s", async (_label, identity, expected) => {
  const { bb, harness } = createFakePluginHost({ agentSkillIds: ["journal"] });
  try {
    const registry = registerTavernTools(TAVERN, bb.agents);
    registerAgentConfiguration(bb, TAVERN, registry, () => identity);
    const selected = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext());
    expect(selected.tools.map(tool => tool.name).sort()).toEqual(expected);
    expect(selected.skills).toEqual(["journal"]);
    expect(Buffer.byteLength(selected.instructions!)).toBeGreaterThan(0);
    expect(Buffer.byteLength(selected.instructions!)).toBeLessThanOrEqual(300);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("keeps the journal if identity lookup fails", async () => {
  const { bb, harness } = createFakePluginHost({ agentSkillIds: ["journal"] });
  try {
    const registry = registerTavernTools(TAVERN, bb.agents);
    registerAgentConfiguration(bb, TAVERN, registry, () => { throw new Error("bad lookup"); });
    const selected = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext());
    expect(selected.tools.map(tool => tool.name)).toEqual(["journal"]);
    expect(harness.logEntries.some(log => log.level === "warn" && log.message.includes("bad lookup"))).toBe(true);
  } finally {
    await harness.lifecycle.dispose();
  }
});
