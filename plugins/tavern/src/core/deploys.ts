import { forgeOid } from "./forge-events.ts";
import type { RunForgeAsync } from "./forges.ts";

export async function shippedCommits(run: RunForgeAsync, checkout: string | null, previous: string | undefined, sha: string) {
  const commits = new Set<string>();
  if (!forgeOid.test(sha)) return commits;
  commits.add(sha);
  if (checkout && previous && previous !== sha && forgeOid.test(previous)) {
    const range = await run("git", checkout, ["--no-replace-objects", "rev-list", "--ancestry-path", `${previous}..${sha}`, "--"]);
    for (const oid of range?.split("\n") ?? []) if (forgeOid.test(oid)) commits.add(oid);
  }
  return commits;
}
