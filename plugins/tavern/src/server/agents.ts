import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { AgentRole } from "../agents/budget.ts";
import type { ThreadId } from "../core/ids.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { ThreadIdentity } from "./identity.ts";
import type { createToolRegistry } from "./tools/registry.ts";

export const journalSkill = "journal";

function roleFor(identity: ThreadIdentity | undefined): AgentRole | undefined {
  if (!identity || identity.job === "descendant") return;
  if (identity.job !== "keeper") return identity.job;
  if (identity.state === "current") return identity.questKind === "home" ? "homeKeeper" : "questKeeper";
}

export function registerAgentConfiguration(
  bb: BbPluginApi, identity: PluginIdentity, registry: ReturnType<typeof createToolRegistry>,
  lookup: (threadId: ThreadId) => ThreadIdentity | undefined,
) {
  const { journalTool } = identity;
  const instructions = `Use ${journalTool} as this thread's checklist for multi-step work or delegation. Start what you are doing, keep it current, and mark work done with evidence. Read the journal skill for fields.`;
  bb.agents.configure(({ thread }) => {
    let role: AgentRole | undefined;
    try {
      role = roleFor(lookup(thread.id));
    } catch (error) {
      bb.log.warn(`Could not select Tavern role for ${thread.id}: ${String(error)}`);
    }
    const tools = role ? registry.forRole(role).map(({ name }) => name) : [journalTool];
    return { tools, skills: [journalSkill], instructions };
  });
}
