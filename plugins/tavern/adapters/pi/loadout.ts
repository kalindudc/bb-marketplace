import { basename, dirname } from "node:path";
import { glob } from "../../src/scope/paths";
import type { Scope } from "../../src/scope/schema";
import { KEEPER_GUARDED_WILDCARD, KEEPER_TOOL_EXCLUSIONS } from "../../src/shared/keeper-tool-policy";

export interface PiPromptOptions {
  appendSystemPrompt?: string;
  sections?: Record<string, string>;
  forceSystemPrompt?: string;
  selectedTools?: string[];
  contextFiles?: { content?: string }[];
  skills?: { name: string; description: string; filePath: string; disableModelInvocation?: boolean }[];
}

const matches = (patterns: readonly string[], name: string) => patterns.some(pattern => pattern === name || pattern.includes("*") && glob(pattern, name));

export function allowPiTool(scope: Scope, name: string): boolean {
  const keeper = scope.role === "keeper" || scope.keeperClass;
  if (keeper && KEEPER_TOOL_EXCLUSIONS.includes(name)) return false;
  const loadout = scope.piLoadout;
  const chosen = !loadout || keeper && loadout.tools.includes(KEEPER_GUARDED_WILDCARD) || matches(loadout.tools, name) || loadout.optIns?.tools?.includes(name);
  return !!chosen && (!scope.tools.hide || matches(scope.tools.allow, name) && !matches(scope.tools.deny, name));
}

const bbContextHeader = /(?:^|\n\n)The following (?:user instructions come from <dataDir>\/AGENTS\.md|workspace instructions come from \.bb\/AGENTS\.md):\n\n/;
const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function trimPiPrompt(options: PiPromptOptions, loadout: Scope["piLoadout"], index: string | undefined, suffix = "") {
  if (!loadout || options.sections?.skills || !options.selectedTools?.some(tool => tool === "read" || tool === "bash")) return index;
  if (index === undefined) {
    const addendum = options.sections?.addendum || options.appendSystemPrompt || "";
    const header = bbContextHeader.exec(addendum);
    const context = [...(options.contextFiles ?? []).map(file => file.content ?? ""), header ? addendum.slice(header.index + header[0].length) : "", suffix];
    const named = new Set(context.join("\n").match(/[\w-]+/g));
    const described = new Set([...loadout.skills, ...loadout.optIns?.skills ?? []]);
    const details: string[] = [], folders = new Map<string, string[]>();
    for (const skill of options.skills ?? []) {
      if (skill.disableModelInvocation) continue;
      const name = xml(skill.name), folder = dirname(skill.filePath);
      if (described.has(skill.name)) details.push(`<skill name="${name}" location="${xml(skill.filePath)}">${xml(skill.description)}</skill>`);
      else if (named.has(skill.name) || basename(skill.filePath) !== "SKILL.md" || basename(folder) !== skill.name || /\s/.test(skill.name))
        details.push(`<skill name="${name}" location="${xml(skill.filePath)}"/>`);
      else {
        const dir = dirname(folder), names = folders.get(dir) ?? [];
        names.push(name);
        folders.set(dir, names);
      }
    }
    index = details.length || folders.size ? [
      "Read a skill when the task matches its description. For grouped names, read dir/name/SKILL.md. Use absolute paths and resolve references from the skill's directory.",
      "<available_skills>", ...details,
      ...[...folders].map(([dir, names]) => `<names dir="${xml(dir)}">${names.join(" ")}</names>`), "</available_skills>",
    ].join("\n") : "";
  }
  if (index) (options.sections ??= {}).skills = index;
  return index;
}
