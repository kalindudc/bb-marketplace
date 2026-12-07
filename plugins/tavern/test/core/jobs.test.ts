import { expect, it } from "vitest";
import { JOBS, jobAfterName, modelFamily } from "../../src/core/jobs.ts";

it("defines exactly four worker jobs, with their default checkout and model", () => {
  expect(Object.entries(JOBS).map(([job, spec]) => [job, spec.environment, spec.model, spec.reasoning])).toEqual([
    ["ranger", "reuse", "", ""],
    ["smith", "worktree", "", ""],
    ["warden", "worktree", "", ""],
    ["wanderer", "reuse", "", ""],
  ]);
});

it("groups known model families across routing aliases without guessing unknown families", () => {
  expect(modelFamily("router/claude-sonnet-5-5")).toBe("claude");
  expect(modelFamily("openai/gpt-6.1-sol")).toBe("gpt");
  expect(modelFamily("fixture/model")).toBe("unknown");
});

it("shows a worker's job once, never after a name that already says it", () => {
  expect(jobAfterName("Cairn", "warden")).toBe("Warden");
  expect(jobAfterName("Scaling Overrides Warden", "warden")).toBeNull();
  expect(jobAfterName("scaling overrides warden", "warden")).toBeNull();
  expect(jobAfterName("Wardenclyffe", "warden")).toBe("Warden");
  expect(jobAfterName("Smithy Warden", "smith")).toBe("Smith");
});
