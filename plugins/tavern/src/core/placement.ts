import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { WORKER_JOBS, type WorkerJob } from "./jobs.ts";

type Inputs = z.output<ReturnType<typeof z.json>>;
const tomlInput = (value: Inputs): boolean =>
  value !== null && (typeof value !== "object" || Object.values(value).every(tomlInput));
const providerInputs = z.json().refine(tomlInput, "TOML cannot store null provider inputs. Omit an unused input.");

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, "Use a project or rule ID.");
const providerId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/, "Use a BB provider ID.");
const repo = z.string().refine(value => {
  if (!/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?\/[^\s/\\?#]+(?:\/[^\s/\\?#]+)*$/i.test(value)) return false;
  const url = URL.parse(`ssh://${value}`);
  return url?.pathname === value.slice(value.indexOf("/")) && !url.pathname.endsWith("/.git");
}, "Use a repository in host/owner/repo form, without a URL scheme or credentials.");
const ruleSchema = z.strictObject({
  id, enabled: z.boolean().optional(),
  jobs: z.array(z.enum(WORKER_JOBS)).nonempty(),
  projects: z.array(id).nonempty().optional(), repos: z.array(repo).nonempty().optional(),
  environmentProvider: providerId, environmentInputs: providerInputs.optional(),
  machineProvider: providerId.optional(), machineInputs: providerInputs.optional(),
  model: z.string().refine(value => value.trim().length > 0, "Name a Pi model or omit the model.").optional(),
}).refine(rule => rule.projects !== undefined || rule.repos !== undefined, "Add at least one project ID or repository.")
  .refine(rule => rule.machineProvider !== undefined || rule.machineInputs === undefined, "Name a machine provider before supplying machine inputs.");
export const placementRulesSchema = z.array(ruleSchema).refine(rules => new Set(rules.map(rule => rule.id)).size === rules.length,
  "Use a unique ID for each placement rule.");
type Rule = z.output<typeof ruleSchema>;
type Spawn = Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0];
type Environment = Extract<Spawn["environment"], { type: "provider" }>;

export function matchesPlacementTarget(rule: Rule, project: string, repository?: string): boolean {
  return rule.projects?.includes(project) === true || (repository !== undefined && rule.repos?.some(repo => {
    const slash = repo.indexOf("/");
    return repo.slice(0, slash).toLowerCase() + repo.slice(slash).replace(/\.git$/, "") === repository;
  }) === true);
}

export async function matchingPlacement(
  value: unknown, job: WorkerJob, project: string, readRepository?: () => Promise<string | undefined>,
): Promise<Rule | undefined> {
  const parsed = placementRulesSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const reason = [issue.path.join("."), issue.message].filter(Boolean).join(": ");
    throw new Error(`Placement rules: ${reason}`);
  }
  let repository: Promise<string | undefined> | undefined;
  for (const rule of parsed.data) {
    if (rule.enabled === false || !rule.jobs.includes(job)) continue;
    if (matchesPlacementTarget(rule, project)) return rule;
    if (rule.repos && readRepository && matchesPlacementTarget(rule, project, await (repository ??= readRepository()))) return rule;
  }
}

export const placementBranch = (questId: string, questShortName: string, name: string) =>
  `tavern/${questId}-${questShortName}-${name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "worker"}`;

export function placementFor(rule: Rule, { questId, questShortName, name, primaryHostId, makerBranch }: {
  questId: string; questShortName: string; name: string; primaryHostId: string | null; makerBranch?: string;
}) {
  const branch = placementBranch(questId, questShortName, name);
  let usesBase = false;
  function fill(value: Inputs): Inputs {
    if (typeof value === "string") return value.replace(/\{(branch|base)\}/g, (_, key) => {
      if (key === "branch") return branch;
      if (!makerBranch) throw new Error(`Placement rule ${rule.id} needs the placed maker's branch ({base}).`);
      usesBase = true;
      return makerBranch;
    });
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)]));
    return value;
  }
  const inputs = fill(rule.environmentInputs ?? null);
  if (makerBranch && !usesBase) throw new Error(`Placement rule ${rule.id} must pass the placed maker's branch as {base} in its environment inputs.`);
  if (!rule.machineProvider && !primaryHostId) throw new Error(`Placement rule ${rule.id} needs BB's main host.`);
  const environment = { type: "provider", environmentProviderId: rule.environmentProvider, inputs,
    machine: rule.machineProvider ? { type: "new", machineProviderId: rule.machineProvider, inputs: rule.machineInputs ?? null }
      : { type: "existing", hostId: primaryHostId! } } satisfies Environment;
  return { rule: rule.id, branch, environment, model: rule.model?.trim(), remote: environment.machine.type === "new" };
}

export type Placement = ReturnType<typeof placementFor>;
