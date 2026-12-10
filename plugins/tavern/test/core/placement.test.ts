import { expect, it, vi } from "vitest";
import { matchingPlacement, placementFor, placementRulesSchema } from "../../src/core/placement.ts";
import { normalizeGitRemote } from "../../src/core/git-remote.ts";
import type { WorkerJob } from "../../src/core/jobs.ts";

const place = async (value: unknown, context: Parameters<typeof placementFor>[1] & { job: WorkerJob; projectId: string }) => {
  const rule = await matchingPlacement(value, context.job, context.projectId);
  return rule && placementFor(rule, context);
};

const rule = { id: "machines", jobs: ["smith", "warden"], projects: ["proj_fixture"],
  environmentProvider: "fixture-checkout", environmentInputs: { checkout: "{branch}" },
  machineProvider: "fixture-compute", machineInputs: { size: "small" }, model: "test/model" };
const context = { projectId: "proj_fixture", questId: "qst_fixture", questShortName: "field-report", name: "Rook", primaryHostId: "host_main" };

it("chooses the first enabled rule that matches the job and project", async () => {
  const rules = [{ ...rule, id: "off", enabled: false }, { ...rule, id: "wrong-project", projects: ["proj_other"] },
    { ...rule, id: "wrong-job", jobs: ["ranger"] }, rule, { ...rule, id: "later" }];
  expect(await place(rules, { ...context, job: "smith" })).toEqual({ rule: "machines", branch: "tavern/qst_fixture-field-report-rook",
    model: "test/model", remote: true, environment: { type: "provider", environmentProviderId: "fixture-checkout",
      machine: { type: "new", machineProviderId: "fixture-compute", inputs: { size: "small" } },
      inputs: { checkout: "tavern/qst_fixture-field-report-rook" } } });
  await expect(place(rules, { ...context, job: "wanderer" })).resolves.toBeUndefined();
});

it("fills a Warden's provider input with the placed maker's branch, never its own branch", async () => {
  const { machineProvider, machineInputs, ...local } = rule;
  expect((await place([{ ...local, environmentInputs: { branch: ["{branch}", "{base}"] } }],
    { ...context, job: "warden", makerBranch: "scratch/smith" }))?.environment).toEqual({
    type: "provider", environmentProviderId: "fixture-checkout", inputs: { branch: ["tavern/qst_fixture-field-report-rook", "scratch/smith"] },
    machine: { type: "existing", hostId: "host_main" },
  });
  await expect(place([rule], { ...context, job: "warden", makerBranch: "scratch/smith" })).rejects.toThrow(/\{base\}/);
});

it("refuses the whole malformed list before matching any rule", async () => {
  for (const value of [JSON.stringify([rule]), [rule, { ...rule }], [{ ...rule, machineProvider: "" }]]) {
    await expect(place(value, { ...context, job: "smith" })).rejects.toThrow(/Placement rules/);
  }
});

it.each([
  "https://user:token@CODE.example/Team/repo.git?hidden=1#fragment",
  "ssh://git@CODE.EXAMPLE:22/Team/repo.git",
  "git@CODE.Example:Team/repo.git",
  "git@code.example:/Team/repo.git",
])("normalizes a Git remote without changing path case: %s", (remote) => {
  expect(normalizeGitRemote(remote)).toBe("code.example/Team/repo");
});

it("keeps non-default ports and refuses local paths as remotes", () => {
  expect(normalizeGitRemote("ssh://git@code.example:2222/Team/repo")).toBe("code.example:2222/Team/repo");
  for (const remote of ["/Team/repo.git", "C:/Team/repo.git", "file://code.example/Team/repo.git", "https://code.example"]) {
    expect(normalizeGitRemote(remote)).toBeUndefined();
  }
});

it("matches by ID or repository in rule order, including rules that specify both", async () => {
  const repoOnly = { ...rule, id: "repo-first", projects: undefined, repos: ["CODE.example/Team/repo"] };
  const both = { ...repoOnly, id: "both", projects: [context.projectId] };
  const read = vi.fn(async () => "code.example/Team/repo");
  await expect(matchingPlacement([rule, repoOnly], "smith", context.projectId, read)).resolves.toMatchObject({ id: "machines" });
  await expect(matchingPlacement([{ ...repoOnly, enabled: false }], "smith", context.projectId, read)).resolves.toBeUndefined();
  await expect(matchingPlacement([repoOnly], "wanderer", context.projectId, read)).resolves.toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  await expect(matchingPlacement([repoOnly, rule], "smith", context.projectId, read)).resolves.toMatchObject({ id: "repo-first" });
  await expect(matchingPlacement([both], "smith", "proj_other", read)).resolves.toMatchObject({ id: "both" });
  await expect(matchingPlacement([both], "smith", context.projectId)).resolves.toMatchObject({ id: "both" });
  await expect(matchingPlacement([both], "smith", context.projectId, read)).resolves.toMatchObject({ id: "both" });
  await expect(matchingPlacement([both], "smith", "proj_other", async () => "code.example/team/repo")).resolves.toBeUndefined();
});

it("refuses rules with no selectors, empty selectors, or a malformed repository key", () => {
  expect(placementRulesSchema.safeParse([{ ...rule, projects: undefined }]).success).toBe(false);
  for (const selectors of [{ projects: [] }, { repos: [] }, { repos: ["https://foo:secret@code.example/team/repo"] }, { repos: ["code.example"] }]) {
    expect(placementRulesSchema.safeParse([{ ...rule, ...selectors }]).success).toBe(false);
  }
});

it("refuses null provider inputs instead of losing them in a TOML export", () => {
  for (const input of [null, { optional: null }, { targets: ["fixture", null] }]) {
    expect(() => placementRulesSchema.parse([{ ...rule, environmentInputs: input }])).toThrow(/TOML/);
    expect(() => placementRulesSchema.parse([{ ...rule, machineInputs: input }])).toThrow(/TOML/);
  }
});
