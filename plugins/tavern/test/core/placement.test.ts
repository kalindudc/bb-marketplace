import { expect, it } from "vitest";
import { matchingPlacement, placementFor, placementRulesSchema } from "../../src/core/placement.ts";
import type { WorkerJob } from "../../src/core/jobs.ts";

const place = (value: unknown, context: Parameters<typeof placementFor>[1] & { job: WorkerJob; projectId: string }) => {
  const rule = matchingPlacement(value, context.job, context.projectId);
  return rule && placementFor(rule, context);
};

const rule = { id: "machines", jobs: ["smith", "warden"], projects: ["proj_fixture"],
  environmentProvider: "fixture-checkout", environmentInputs: { checkout: "{branch}" },
  machineProvider: "fixture-compute", machineInputs: { size: "small" }, model: "test/model" };
const context = { projectId: "proj_fixture", questId: "qst_fixture", questShortName: "field-report", name: "Rook", primaryHostId: "host_main" };

it("chooses the first enabled rule that matches the job and project", () => {
  const rules = [{ ...rule, id: "off", enabled: false }, { ...rule, id: "wrong-project", projects: ["proj_other"] },
    { ...rule, id: "wrong-job", jobs: ["ranger"] }, rule, { ...rule, id: "later" }];
  expect(place(rules, { ...context, job: "smith" })).toEqual({ rule: "machines", branch: "tavern/qst_fixture-field-report-rook",
    model: "test/model", remote: true, environment: { type: "provider", environmentProviderId: "fixture-checkout",
      machine: { type: "new", machineProviderId: "fixture-compute", inputs: { size: "small" } },
      inputs: { checkout: "tavern/qst_fixture-field-report-rook" } } });
  expect(place(rules, { ...context, job: "wanderer" })).toBeUndefined();
});

it("fills a Warden's provider input with the placed maker's branch, never its own branch", () => {
  const { machineProvider, machineInputs, ...local } = rule;
  expect(place([{ ...local, environmentInputs: { branch: ["{branch}", "{base}"] } }],
    { ...context, job: "warden", makerBranch: "scratch/smith" })?.environment).toEqual({
    type: "provider", environmentProviderId: "fixture-checkout", inputs: { branch: ["tavern/qst_fixture-field-report-rook", "scratch/smith"] },
    machine: { type: "existing", hostId: "host_main" },
  });
  expect(() => place([rule], { ...context, job: "warden", makerBranch: "scratch/smith" })).toThrow(/\{base\}/);
});

it("refuses the whole malformed list before matching any rule", () => {
  for (const value of [JSON.stringify([rule]), [rule, { ...rule }], [{ ...rule, machineProvider: "" }]]) {
    expect(() => place(value, { ...context, job: "smith" })).toThrow(/Placement rules/);
  }
});

it("refuses null provider inputs instead of losing them in a TOML export", () => {
  for (const input of [null, { optional: null }, { targets: ["fixture", null] }]) {
    expect(() => placementRulesSchema.parse([{ ...rule, environmentInputs: input }])).toThrow(/TOML/);
    expect(() => placementRulesSchema.parse([{ ...rule, machineInputs: input }])).toThrow(/TOML/);
  }
});
