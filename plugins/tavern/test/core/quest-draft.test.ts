import { expect, it } from "vitest";
import { draftChoice, draftGoal, draftItem, questStartRefusal } from "../../src/core/quest-draft.ts";

it("round-trips a human name and rejects foreign or malformed draft items", () => {
  expect(draftChoice(`new-quest:${draftItem({ mode: "quest", seed: 42, name: "L’été à pied" })}`))
    .toEqual({ mode: "quest", seed: 42, name: "L’été à pied" });
  expect(draftChoice(`new-quest:${draftItem({ mode: "home" })}`)).toEqual({ mode: "home" });
  expect(draftChoice("other:quest:42:")).toBeUndefined();
  expect(draftChoice("new-quest:quest:4294967296:")).toBeUndefined();
  expect(draftChoice("new-quest:quest:42:<bad>")).toBeUndefined();
  expect(draftGoal("@Tavern Read @Log\nThen report", [{ from: 0, to: 7 }])).toBe("Read @Log\nThen report");
  expect(draftGoal("Read @Tavern and @Tavern", [{ from: 17, to: 24 }, { from: 5, to: 12 }])).toBe("Read  and");
});

it.each([
  [undefined, "pi", "Goal", /project/],
  ["proj_personal", "pi", "Goal", /project/],
  ["proj_sample", "other", "Goal", /Pi/],
  ["proj_sample", "pi", "", /goal/],
  ["proj_sample", "pi", "Goal", undefined],
] as const)("reports an actionable quest refusal, if any (%s, %s, %s)", (project, provider, goal, message) => {
  const refusal = questStartRefusal(project, provider, goal);
  if (message) expect(refusal).toMatchObject({ text: expect.stringMatching(message) });
  else expect(refusal).toBeUndefined();
});
