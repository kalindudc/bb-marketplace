import { expect, it } from "vitest";
import { JOBS, modelFamily } from "../../src/core/jobs.ts";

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
