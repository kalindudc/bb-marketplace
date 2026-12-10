import { createFakePluginHost, makePluginAgentConfigurationContext } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { TAVERN } from "../../src/plugin-id.ts";
import { registerAgentConfiguration } from "../../src/server/agents.ts";
import type { ThreadIdentity } from "../../src/server/identity.ts";
import { registerTavernTools } from "../../src/server/tools/registry.ts";

const scope = { questId: "qst_example", questKind: "quest" } as const;
const keeper = { ...scope, job: "keeper", revision: 1, name: "Moss", state: "current" } as const;

const skills = ["journal", "tavern-settings"];

it.each<[string, ThreadIdentity | undefined, string[]]>([
  ["plain", undefined, ["journal"]],
  ["Keeper", keeper, ["journal", "tavern_ask", "tavern_close", "tavern_grant", "tavern_hire", "tavern_ledger", "tavern_note", "tavern_plan", "tavern_release", "tavern_report", "tavern_status", "tavern_tell", "tavern_wake", "tavern_work"]],
  ["home Keeper", { ...keeper, questKind: "home" }, ["journal", "tavern_ask", "tavern_close", "tavern_grant", "tavern_ledger", "tavern_note", "tavern_plan", "tavern_raven", "tavern_replace", "tavern_start", "tavern_status", "tavern_tell", "tavern_wake", "tavern_work"]],
  ["outpost Keeper", { ...keeper, questKind: "outpost" }, ["journal", "tavern_ask", "tavern_close", "tavern_grant", "tavern_hire", "tavern_ledger", "tavern_note", "tavern_plan", "tavern_release", "tavern_report", "tavern_status", "tavern_tell", "tavern_wake", "tavern_work"]],
  ["fenced Keeper", { ...keeper, state: "fenced" }, ["journal"]],
  ["child thread of a Keeper", { ...scope, job: "descendant", rootThreadId: "thr_keeper", state: "current" } as ThreadIdentity, ["journal"]],
  ...(["warden", "smith", "ranger", "wanderer"] as const).map(
    (job): [string, ThreadIdentity, string[]] => [job, { ...scope, job }, ["journal", "tavern_ask", "tavern_grant", "tavern_ledger", "tavern_note", "tavern_report", "tavern_status", "tavern_wake"]],
  ),
])("selects only the declared tools and skills for %s", async (_label, identity, expected) => {
  const { bb, harness } = createFakePluginHost({ agentSkillIds: skills });
  try {
    const registry = registerTavernTools(TAVERN, bb.agents);
    registerAgentConfiguration(bb, TAVERN, registry, () => identity);
    const selected = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext());
    expect(selected.tools.map(tool => tool.name).sort()).toEqual(expected);
    const report = selected.tools.find(({ name }) => name === "tavern_report");
    if (report) expect(JSON.stringify(report.inputSchema).includes('"verdict"')).toBe(identity?.job === "warden");
    const status = selected.tools.find(({ name }) => name === "tavern_status");
    if (status) expect(JSON.stringify(status.inputSchema).includes('"slack"')).toBe(identity?.job === "keeper");
    expect(selected.skills).toEqual(skills);
    expect(selected.instructions).toContain("tavern-settings");
    expect(Buffer.byteLength(selected.instructions!)).toBeGreaterThan(0);
    expect(Buffer.byteLength(selected.instructions!)).toBeLessThanOrEqual(300);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("keeps the journal and settings skill if identity lookup fails", async () => {
  const { bb, harness } = createFakePluginHost({ agentSkillIds: skills });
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
