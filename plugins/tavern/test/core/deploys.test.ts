import { expect, it, vi } from "vitest";
import { shippedCommits } from "../../src/core/deploys.ts";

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
