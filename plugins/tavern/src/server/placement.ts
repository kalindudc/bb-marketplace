import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { normalizeGitRemote } from "../core/git-remote.ts";
import type { WorkerJob } from "../core/jobs.ts";
import { matchingPlacement } from "../core/placement.ts";

export function resolvePlacement(bb: BbPluginApi, rules: unknown, job: WorkerJob, projectId: string) {
  return matchingPlacement(rules, job, projectId, async () => {
    let gitRemoteUrl: string | null;
    try { ({ gitRemoteUrl } = await bb.sdk.projects.get({ projectId })); }
    catch {
      bb.log.warn(`Tavern placement for project ${projectId}: BB could not read the project remote. Repository rules were skipped.`);
      return;
    }
    const repository = gitRemoteUrl ? normalizeGitRemote(gitRemoteUrl) : undefined;
    if (!repository) {
      bb.log.warn(`Tavern placement for project ${projectId}: BB has no usable Git remote for this project. Repository rules were skipped.`);
    }
    return repository;
  });
}
