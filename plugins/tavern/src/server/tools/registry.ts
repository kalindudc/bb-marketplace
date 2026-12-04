import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { AGENT_BUDGET, type AgentRole, type ToolId } from "../../agents/budget.ts";
import type { PluginIdentity } from "../../plugin-id.ts";
import type { Asks } from "../asks.ts";
import type { Authority } from "../guard/route.ts";
import type { QuestService } from "../quests.ts";
import { registerJournalTool, type JournalTools } from "./journal.ts";
import { registerAskTool } from "./tavern-ask.ts";
import { registerCloseTool } from "./tavern-close.ts";
import { registerLedgerTool } from "./tavern-ledger.ts";
import { registerPlanTool } from "./tavern-plan.ts";
import { registerGrantTool } from "./tavern-grant.ts";

type Agents = Pick<BbPluginApi["agents"], "registerTool">;
type Registration = Parameters<Agents["registerTool"]>[0];
type Tool<Schema extends z.ZodType> = Omit<Registration, "name" | "parameters" | "execute"> & {
  parameters: Schema;
  execute(params: z.output<Schema>, ctx: Parameters<Registration["execute"]>[1]): ReturnType<Registration["execute"]>;
};
type RegisteredTool = Readonly<{
  id: ToolId;
  name: string;
  description: string;
  parameters: unknown;
  instructions?: string;
  roles: readonly AgentRole[];
}>;

export function createToolRegistry(identity: PluginIdentity, agents?: Agents) {
  const tools = new Map<ToolId, RegisteredTool>();
  return {
    register<Schema extends z.ZodType>(id: ToolId, roles: readonly AgentRole[], tool: Tool<Schema>): void {
      const name = id === "journal" ? identity.journalTool : `${identity.toolPrefix}${id}`;
      if (tools.has(id)) throw new Error(`Tool ${name} is already registered`);
      const { description, instructions } = tool;
      const parameters = tool.parameters.toJSONSchema({ io: "input" });
      agents?.registerTool<Schema>({ ...tool, name });
      tools.set(id, { id, name, description, parameters, instructions, roles: [...roles] });
    },
    all: () => [...tools.values()],
    forRole: (role: AgentRole) => [...tools.values()].filter((tool) => tool.roles.includes(role)),
  };
}

export function registerTavernTools(
  identity: PluginIdentity, agents?: Agents, authority?: Authority, journal?: JournalTools, quests?: QuestService, asks?: Asks,
) {
  const registry = createToolRegistry(identity, agents);
  registerGrantTool(registry, authority);
  registerJournalTool(registry, Object.keys(AGENT_BUDGET.roles) as AgentRole[], journal);
  registerPlanTool(registry, quests);
  registerLedgerTool(registry, quests);
  registerCloseTool(registry, quests);
  registerAskTool(registry, asks);
  return registry;
}
