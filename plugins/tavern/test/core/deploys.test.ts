import { expect, it, vi } from "vitest";
import { shippedCommits } from "../../src/core/deploys.ts";
import { githubDeploys } from "../../src/core/forge-github.ts";
import { gitlab } from "../../src/core/forge-gitlab.ts";
import type { ForgeDeploy } from "../../src/core/forge-events.ts";

const before = "a".repeat(40), merged = "b".repeat(40), deployed = "c".repeat(40), unrelated = "d".repeat(40);

it("recognizes the deploy SHA directly without needing a checkout or an earlier success", async () => {
  const run = vi.fn();
  expect(await shippedCommits(run, null, undefined, merged)).toEqual(new Set([merged]));
  expect(run).not.toHaveBeenCalled();
});

it("reads a later deploy range with one local git command and no forge-derived flags", async () => {
  const run = vi.fn(async () => deployed + "\n" + merged + "\n");
  expect(await shippedCommits(run, "/fixture", before, deployed)).toEqual(new Set([deployed, merged]));
  expect(run).toHaveBeenCalledExactlyOnceWith("git", "/fixture", ["--no-replace-objects", "rev-list", "--ancestry-path", `${before}..${deployed}`, "--"]);
  expect((await shippedCommits(run, "/fixture", before, deployed)).has(unrelated)).toBe(false);
  run.mockResolvedValueOnce(undefined as never);
  expect(await shippedCommits(run, "/fixture", before, deployed)).toEqual(new Set([deployed]));
  run.mockClear();
  expect(await shippedCommits(run, "/fixture", "--all", deployed)).toEqual(new Set([deployed]));
  expect(run).not.toHaveBeenCalled();
});

it("fetches GitHub statuses only for new deployments since the oldest watched merge, and replays known terminal ones", async () => {
  const repository = "https://github.com/team/app";
  const old = "2026-01-01T00:00:00Z", merge = "2026-01-01T00:01:00Z", recent = "2026-01-01T00:02:00Z";
  const rows = Array.from({ length: 100 }, (_, n) => ({
    id: 100 - n, sha: deployed, environment: "preview", created_at: n < 2 ? recent : old,
  }));
  const done: ForgeDeploy = { v: 1, id: "recorded", sha: deployed, environment: "preview", state: "success", at: recent, sourceId: 100 };
  const run = vi.fn(async (_program: string, _cwd: string, args: readonly string[]) =>
    JSON.stringify(args.at(-1)!.includes("/statuses") ? [{ id: 1, state: "pending", created_at: recent }] : rows));
  const result = await githubDeploys(run, { cwd: "/fixture", cursor: "", textBytes: 8192, byRepository: true,
    commits: [{ repository, sha: merged }], githubWindow: { since: Date.parse(merge), known: () => new Map([[100, [done]]]) },
  });
  expect(run.mock.calls.map(([, , args]) => args.at(-1))).toEqual([
    "repos/team/app/deployments?per_page=100", "repos/team/app/deployments/99/statuses?per_page=100",
  ]);
  expect(result.events).toEqual([expect.objectContaining({ state: "pending", sourceId: 99 }), done]);
});

it("reads the newest GitLab page in ascending intake order", async () => {
  const run = vi.fn(async (_program: string, _cwd: string, _args: readonly string[]) =>
    JSON.stringify([3, 2, 1].map(id => ({ id, sha: deployed, status: "success",
      environment: { name: String(id) }, updated_at: "2026-01-01T00:00:00Z" }))));
  const result = await gitlab.deploys!(run, { cwd: "/fixture", cursor: "", textBytes: 8192, byRepository: true,
    commits: [{ repository: "https://gitlab.com/team/app", sha: merged }],
  });
  expect(run.mock.calls[0][2].at(-1)).toBe("projects/team%2Fapp/deployments?order_by=id&sort=desc&per_page=100");
  expect(result.events.map(row => row.environment)).toEqual(["1", "2", "3"]);
});
