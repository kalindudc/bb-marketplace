import type { Scope } from "../scope/schema";

export const KEEPER_TOOL_EXCLUSIONS: readonly string[] = [
  "spawn", "halt", "bb_workflow_run", "update_environment_directory", "loom_propose", "AskUserQuestion", "burn_set_budget",
];

export const KEEPER_GUARDED_WILDCARD = "__tavern_keeper_guarded_wildcard__";
const legacyTools = [
  "read", "bash", "write", "edit", "codemode", "grep", "find", "ls", "powershell", "journal", "quest", "tavern_*", "flare", "flare_list",
  "compaction_point", "ScheduleWakeup", "ListWakeups", "CancelWakeup", "shuttle_feedback_done", "shuttle_prs", "browser", "*_browser",
  "cortex_*", "shuttle_link", "check_ui", "ui_examples",
];

export function projectKeeperToolDenies(scope: Scope): Scope {
  const loadout = scope.piLoadout;
  if (!(scope.role === "keeper" || scope.keeperClass) || !loadout?.tools.includes("*")) return scope;
  // An older running Pi process must keep its old tool list until it has the gateway guards.
  const tools = [...loadout.tools.filter(name => name !== "*"), ...legacyTools, KEEPER_GUARDED_WILDCARD];
  return { ...scope, piLoadout: { ...loadout, tools: [...new Set(tools)] },
    tools: { allow: scope.tools.hide ? scope.tools.allow : ["*"], hide: true, deny: [...new Set([...scope.tools.deny, ...KEEPER_TOOL_EXCLUSIONS])] } };
}
