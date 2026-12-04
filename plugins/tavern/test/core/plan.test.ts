import { expect, it } from "vitest";
import { changePlan, emptyPlan } from "../../src/core/plan.ts";

it("edits one item by id and rejects a stale write without replacing the rest", () => {
  const first = changePlan(emptyPlan(), { basedOn: 0, section: "deliverables", id: "guide", text: "Draft" });
  const second = changePlan(first, { basedOn: 1, section: "rules", id: "privacy", text: "Use synthetic data" });
  expect(() => changePlan(second, { basedOn: 1, section: "deliverables", id: "guide", text: "Old" })).toThrow(/basedOn: 2/);
  const revised = changePlan(second, { basedOn: 2, section: "deliverables", id: "guide", text: "Reviewed" });
  expect(revised).toMatchObject({
    changeCount: 3, deliverables: [{ id: "guide", text: "Reviewed", state: "claimed" }],
    rules: [{ id: "privacy", text: "Use synthetic data" }],
  });
  expect(changePlan(revised, { basedOn: 3, section: "rules", id: "privacy", remove: true }).rules).toEqual([]);
  expect(() => changePlan(revised, { basedOn: 3, section: "rules", id: "unknown", remove: true })).toThrow(/not found/);
});

it("keeps seen evidence on a no-op but makes changed wording a new claim", () => {
  const plan = { ...emptyPlan(), deliverables: [{ id: "guide", text: "Reviewed", state: "seen" as const }] };
  expect(changePlan(plan, { basedOn: 0, section: "deliverables", id: "guide", text: "Reviewed" })).toBe(plan);
  expect(changePlan(plan, { basedOn: 0, section: "deliverables", id: "guide", text: "Revised" }).deliverables)
    .toEqual([{ id: "guide", text: "Revised", state: "claimed" }]);
});

it("caps all notes together in UTF-8 bytes", () => {
  const plan = changePlan(emptyPlan(), { basedOn: 0, section: "notes", id: "handoff", text: "ø".repeat(1024) });
  expect(() => changePlan(plan, { basedOn: 1, section: "notes", id: "extra", text: "!" })).toThrow(/2,048 bytes/);
  expect(changePlan(plan, { basedOn: 1, section: "notes", id: "handoff", text: "Next step" }).notes)
    .toEqual([{ id: "handoff", text: "Next step" }]);
});
