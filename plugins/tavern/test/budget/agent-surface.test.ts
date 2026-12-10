import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { globSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { registerTavern } from "../../server.ts";
import { AGENT_BUDGET, assertByteCeiling, toolBytes, type AgentRole } from "../../src/agents/budget.ts";
import { TAVERN, TAVERN_LAB } from "../../src/plugin-id.ts";
import { keeperInstructions } from "../../src/server/keeper-instructions.ts";
import { settingsPointer, setupPointer } from "../../src/server/agents.ts";
import { createToolRegistry, registerTavernTools } from "../../src/server/tools/registry.ts";

const roles = Object.keys(AGENT_BUDGET.roles) as AgentRole[];

it.each([TAVERN, TAVERN_LAB])("pins the tool list and byte budgets for $pluginId", (identity) => {
  const registry = registerTavernTools(identity);
  const names = Object.fromEntries(roles.map((role) => {
    const tools = registry.forRole(role);
    for (const tool of tools) {
      assertByteCeiling(tool.name, toolBytes(tool), AGENT_BUDGET.tools[tool.id]);
    }
    const bytes = tools.reduce((sum, tool) => sum + toolBytes(tool), 2 + Math.max(0, tools.length - 1));
    assertByteCeiling(role, bytes, AGENT_BUDGET.roles[role].tools);
    return [role, tools.map(({ name }) => name).sort()];
  }));
  const expected = [`${identity.toolPrefix}grant`, `${identity.toolPrefix}wake`, `${identity.toolPrefix}note`, `${identity.toolPrefix}status`, identity.journalTool].sort();
  const questKeeper = [...expected, ...["ask", "close", "hire", "ledger", "plan", "release", "report", "tell", "work"].map((name) => identity.toolPrefix + name)].sort();
  const homeKeeper = [...expected, ...["ask", "close", "ledger", "plan", "raven", "replace", "start", "tell", "work"].map((name) => identity.toolPrefix + name)].sort();
  const worker = [...expected, ...["ledger", "report"].map((name) => identity.toolPrefix + name)].sort();
  expect(names).toEqual(Object.fromEntries(roles.map((role) => [
    role, role === "questKeeper" ? questKeeper : role === "homeKeeper" ? homeKeeper : role === "setup" ? [identity.journalTool] : worker,
  ])));
  const wake = registry.forRole("questKeeper").find(({ id }) => id === "wake")!;
  expect(wake.parameters).toHaveProperty("properties.when.properties.kind.enum", ["quest", "work-item", "forge"]);
  expect(AGENT_BUDGET.roles.smith.tools).toBe(4_720);
  expect(AGENT_BUDGET.roles.warden.tools).toBe(5_220);
  for (const role of roles.filter(role => role !== "setup")) {
    const ledger = registry.forRole(role).find(({ id }) => id === "ledger")!;
    if (role.endsWith("Keeper")) expect(ledger.parameters.properties).toHaveProperty("kind.type", "string");
    else expect(ledger.parameters.properties).not.toHaveProperty("kind");
  }
  const hire = registry.forRole("questKeeper").find(({ id }) => id === "hire")!;
  expect(hire.parameters.properties).not.toHaveProperty("name");
  for (const role of ["homeKeeper", "questKeeper"] as const) {
    const close = registry.forRole(role).find(({ id }) => id === "close")!;
    expect(JSON.stringify(close.parameters).includes('"questIds"')).toBe(role === "homeKeeper");
  }
  for (const role of roles.filter((role) => role !== "homeKeeper" && role !== "setup")) {
    const report = registry.forRole(role).find(({ id }) => id === "report")!;
    expect(JSON.stringify(report.parameters).includes('"verdict"')).toBe(role === "warden");
  }
});

it.each([TAVERN, TAVERN_LAB])("uses the same registry on the $pluginId host", async (identity) => {
  const { bb, harness } = createFakePluginHost({ pluginId: identity.pluginId });
  try {
    registerTavern(bb, identity);
    const expected = registerTavernTools(identity).all().map(({ name }) => name).sort();
    const registered = harness.inspection.registrations.agentTools;
    expect(registered.map(({ name }) => name).sort()).toEqual(expected);
    const hireSchema: unknown = registered.find(({ name }) => name === `${identity.toolPrefix}hire`)!.inputSchema;
    expect(hireSchema).not.toHaveProperty("properties.name");
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("keeps a tool's input schema, name and description and forwards its handler to BB", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN_LAB.pluginId });
  try {
    const registry = createToolRegistry(TAVERN_LAB, bb.agents);
    const parameters = z.object({ note: z.string().default("done") });
    registry.register("report", ["smith"], {
      description: "Report evidence.",
      parameters,
      execute: ({ note }) => note,
    });
    const [tool] = registry.forRole("smith");
    const [hostTool] = harness.inspection.registrations.agentTools;
    expect(tool.name).toBe("lab_report");
    expect(tool.description).toBe("Report evidence.");
    expect(tool.parameters).toEqual(hostTool.inputSchema);
    expect(registry.forRole("ranger")).toEqual([]);
    expect(await harness.behavior.callAgentTool("lab_report", {})).toBe("done");
    expect(() => registry.register("report", ["ranger"], {
      description: "Repeat evidence.", parameters, execute: ({ note }) => note,
    })).toThrow(/already registered/);
    registry.register("journal", ["smith", "ranger"], {
      description: "Read the journal.", parameters: z.object({}), execute: () => "done",
    });
    expect(registry.forRole("ranger").map(({ name }) => name)).toEqual(["lab_journal"]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("accepts the byte ceiling exactly and rejects a fixture tool one byte over", () => {
  const parameters = z.object({});
  const fixture = (description: string) => {
    const registry = createToolRegistry(TAVERN);
    registry.register("report", ["warden"], { description, parameters, execute: () => "done" });
    return registry.all()[0];
  };
  const ceiling = AGENT_BUDGET.tools.report;
  const padding = "x".repeat(ceiling - toolBytes(fixture("")) - 2);
  const exact = fixture(`é${padding}`);
  const over = fixture(`é${padding}x`);
  expect(toolBytes(exact)).toBe(ceiling);
  expect(toolBytes(over)).toBe(ceiling + 1);
  assertByteCeiling(exact.name, toolBytes(exact), ceiling);
  expect(() => assertByteCeiling(over.name, toolBytes(over), ceiling)).toThrow(/1 byte over/);
});

it("directs a Keep all setup answer to read-back rather than another card or an early stop", () => {
  const skill = readFileSync(join(import.meta.dirname, "../../skills/tavern-setup/SKILL.md"), "utf8");
  expect(skill).toContain("On Keep all, skip the settings card and go to Read back.");
  expect(skill).not.toContain("Stop on Keep all");
});

it.each([TAVERN, TAVERN_LAB])("names $pluginId tools in the Keeper prompts", (identity) => {
  const entry = new URL("../../server.ts", import.meta.url).href;
  const shared = ["wake", "ask", "status", "work", "note"];
  const workerTools = ["hire", "tell", "release"];
  for (const role of ["keeper", "outpost", "home"] as const) {
    const prompt = keeperInstructions(identity, entry, role)("qst_sample", "");
    for (const tool of [...shared, ...(role === "home" ? ["start", "tell"] : workerTools)]) {
      expect(prompt).toContain(identity.toolPrefix + tool);
    }
    expect(prompt).toMatch(/never (?:use )?spawn/i);
    if (role !== "home") expect(prompt).toContain("recheck: true");
    if (role === "outpost") expect(prompt).toContain("Hold a standing duty with no finish line.");
  }
  const skill = readFileSync(new URL("../../skills/keeper/SKILL.md", import.meta.url), "utf8");
  for (const tool of [...shared, ...workerTools]) expect(skill).toContain(TAVERN.toolPrefix + tool);
  expect(skill).toContain("Never use spawn, minions, subagents or workflows");
});

it("requires every agent instruction file to have a byte ceiling and stay within it", () => {
  assertByteCeiling("Tavern settings pointer", Buffer.byteLength(settingsPointer), AGENT_BUDGET.settingsPointer);
  assertByteCeiling("Tavern setup pointer", Buffer.byteLength(setupPointer), AGENT_BUDGET.setupPointer);
  const cwd = join(import.meta.dirname, "../..");
  const budgets: Readonly<Record<string, number>> = AGENT_BUDGET.instructionFiles;
  const paths = globSync(["src/agents/**/*.md", "skills/**/*.md"], { cwd }).sort();
  for (const path of paths) {
    expect(budgets[path], `No instruction budget for ${path}`).toBeGreaterThan(0);
    assertByteCeiling(path, statSync(join(cwd, path)).size, budgets[path]);
  }
});
