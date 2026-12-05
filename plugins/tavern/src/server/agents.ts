import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { AgentRole } from "../agents/budget.ts";
import type { WorkerJob } from "../core/jobs.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { resolveSetupIdentity, ThreadIdentity } from "./identity.ts";
import type { createToolRegistry } from "./tools/registry.ts";

export const keeperSkill = "keeper";
export const journalSkill = "journal";
export const workerSkill = "worker";
export const settingsSkill = "tavern-settings";
export const setupPointer = "Read the tavern-setup skill and follow its preview and approval steps before changing Tavern settings.";
export const settingsPointer = "Read the tavern-settings skill to look up, change or export Tavern settings.";

function roleFor(identity: ThreadIdentity | undefined): AgentRole | undefined {
  if (!identity || identity.job === "descendant" || identity.state === "fenced") return;
  if (identity.job !== "keeper") return identity.job;
  if (identity.state === "current") return identity.questKind === "home" ? "homeKeeper" : "questKeeper";
}

export function registerAgentConfiguration(
  bb: BbPluginApi, identity: PluginIdentity, registry: ReturnType<typeof createToolRegistry>,
  lookup: (threadId: ThreadId) => ThreadIdentity | undefined,
  keeper?: (questId: QuestId) => string,
  worker?: (job: WorkerJob) => string,
  replacement?: (questId: QuestId) => ThreadId | undefined,
  home?: (questId: QuestId) => string,
  setup?: (threadId: ThreadId) => ReturnType<typeof resolveSetupIdentity>,
  outpost?: (questId: QuestId) => string,
) {
  const { journalTool } = identity;
  const fallback = {
    tools: [journalTool], skills: [journalSkill, settingsSkill],
    instructions: `${settingsPointer}\nUse ${journalTool} as this thread's checklist for multi-step work or delegation. Start what you are doing, keep it current, and mark work done with evidence. Read the journal skill for fields.`,
  };
  bb.agents.configure(({ thread }) => {
    try {
      if (setup?.(thread.id)?.job === "setup") {
        return { ...fallback, skills: ["tavern-setup", ...fallback.skills],
          tools: registry.forRole("setup").map(tool => tool.name), instructions: setupPointer + "\n" + fallback.instructions };
      }
      const owner = lookup(thread.id);
      if (owner?.job === "keeper" && owner.state === "fenced") {
        const current = replacement?.(owner.questId);
        if (current) return { ...fallback, instructions: fallback.instructions + "\n" +
          `You no longer hold quest ${owner.questId}. Its Keeper is now thread ${current}. Do not change files in this checkout; tell the user to write in thread ${current}.` };
      }
      const role = roleFor(owner);
      if (!role || !owner) return fallback;
      const tools = registry.forRole(role).map(({ name, override, parameters }) => override ? { name, parameters } : name);
      const keeperInstructions = role === "homeKeeper" ? home
        : role === "questKeeper" ? owner.questKind === "outpost" ? outpost : keeper : undefined;
      if (keeperInstructions) {
        const instructions = keeperInstructions(owner.questId) + "\n\n" + fallback.instructions;
        return { tools, skills: [...fallback.skills, keeperSkill], instructions };
      }
      if (worker && owner.job !== "keeper" && owner.job !== "descendant") {
        const instructions = worker(owner.job) + "\n\n" + fallback.instructions;
        return { tools, skills: [...fallback.skills, workerSkill], instructions };
      }
      return { ...fallback, tools };
    } catch (error) {
      bb.log.warn(`Could not select Tavern role for ${thread.id}: ${String(error)}`);
      return fallback;
    }
  });
}
