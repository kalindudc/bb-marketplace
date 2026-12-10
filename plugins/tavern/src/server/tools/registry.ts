import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { AGENT_BUDGET, type AgentRole, type ToolId } from "../../agents/budget.ts";
import type { PluginIdentity } from "../../plugin-id.ts";
import type { Asks } from "../asks.ts";
import type { Authority } from "../guard/route.ts";
import type { QuestService } from "../quests.ts";
import type { Home } from "../home.ts";
import type { Workers } from "../workers.ts";
import { registerHireTool } from "./tavern-hire.ts";
import { registerReleaseTool } from "./tavern-release.ts";
import { registerReportTool } from "./tavern-report.ts";
import { registerTellTool } from "./tavern-tell.ts";
import { registerJournalTool, type JournalTools } from "./journal.ts";
import { registerAskTool } from "./tavern-ask.ts";
import { registerCloseTool } from "./tavern-close.ts";
import { registerLedgerTool } from "./tavern-ledger.ts";
import { registerPlanTool } from "./tavern-plan.ts";
import { registerGrantTool } from "./tavern-grant.ts";
import { registerStartTool } from "./tavern-start.ts";
import { registerReplaceTool } from "./tavern-replace.ts";
import { registerRavenTool } from "./tavern-raven.ts";
import { registerWorkTool } from "./tavern-work.ts";
import type { Work } from "../work.ts";
import type { Database } from "../../store/db.ts";
import { registerWakeTool } from "./tavern-wake.ts";
import type { Wakes } from "../wakes.ts";
import type { Ravens } from "../ravens/reader.ts";
import type { Notes } from "../notes.ts";
import { registerNoteTool } from "./tavern-note.ts";
import type { StatusService } from "../status.ts";
import { registerStatusTool } from "./tavern-status.ts";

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
  parameters: Record<string, unknown>;
  overrides: readonly { roles: readonly AgentRole[]; parameters: Record<string, unknown> }[];
  instructions?: string;
  roles: readonly AgentRole[];
}>;

export function createToolRegistry(identity: PluginIdentity, agents?: Agents, fence?: (threadId: string) => void) {
  const tools = new Map<ToolId, RegisteredTool>();
  return {
    register<Schema extends z.ZodType>(
      id: ToolId, roles: readonly AgentRole[], tool: Tool<Schema>,
      narrow?: { roles: readonly AgentRole[]; parameters: z.ZodType } | readonly { roles: readonly AgentRole[]; parameters: z.ZodType }[],
    ): void {
      const name = id === "journal" ? identity.journalTool : `${identity.toolPrefix}${id}`;
      if (tools.has(id)) throw new Error(`Tool ${name} is already registered`);
      const { description, instructions } = tool;
      const parameters = tool.parameters.toJSONSchema({ io: "input" });
      agents?.registerTool<Schema>({
        ...tool, name,
        execute(params, ctx) {
          if (id !== "journal") fence?.(ctx.threadId);
          return tool.execute(params, ctx);
        },
      });
      const overrides = (narrow === undefined ? [] : Array.isArray(narrow) ? narrow : [narrow])
        .map((row: { roles: readonly AgentRole[]; parameters: z.ZodType }) => ({ roles: row.roles, parameters: row.parameters.toJSONSchema({ io: "input" }) }));
      tools.set(id, { id, name, description, parameters, instructions, roles: [...roles], overrides });
    },
    all: () => [...tools.values()],
    forRole: (role: AgentRole) => [...tools.values()].filter((tool) => tool.roles.includes(role)).map((tool) => {
      const override = tool.overrides.find(row => row.roles.includes(role));
      return { ...tool, override, parameters: override?.parameters ?? tool.parameters };
    }),
  };
}

export function registerTavernTools(
  identity: PluginIdentity, agents?: Agents, authority?: Authority, journal?: JournalTools, quests?: QuestService, asks?: Asks,
  workers?: Workers, fence?: (threadId: string) => void, home?: Home, ravens?: Ravens, wakes?: Wakes, work?: Work, db?: Database, notes?: Notes, status?: StatusService,
) {
  const registry = createToolRegistry(identity, agents, fence);
  registerGrantTool(registry, authority);
  registerWakeTool(registry, wakes);
  registerRavenTool(registry, ravens);
  registerJournalTool(registry, Object.keys(AGENT_BUDGET.roles) as AgentRole[], journal);
  registerPlanTool(registry, quests);
  registerLedgerTool(registry, quests, home);
  registerCloseTool(registry, quests);
  registerWorkTool(registry, quests, home, work, db);
  registerAskTool(registry, asks);
  registerHireTool(registry, workers);
  registerTellTool(registry, workers, home);
  registerStartTool(registry, home);
  registerReplaceTool(registry, home);
  registerReleaseTool(registry, workers);
  registerReportTool(registry, workers);
  registerNoteTool(registry, notes);
  registerStatusTool(registry, status);
  return registry;
}
