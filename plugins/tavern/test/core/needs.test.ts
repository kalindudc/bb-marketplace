import { expect, it } from "vitest";
import { projectNeeds } from "../../src/core/needs.ts";
import { projectStanding } from "../../src/core/standing.ts";

const facts = (openAsks: number, paused = false, keeperFailed = false) => ({
  ...projectStanding({ closed: false, paused, openAsks, keeperFailed, keeperActive: false, openSteps: false,
    blockedSteps: 0, now: 1, lastActivityAt: 0, blockedMinutes: 60 }),
});
const ask = (id: string, questId: string, createdAt = 10) => ({ id, questId, createdAt });
it("counts hidden rows and settings, sorts ties by quest and id, and points to the first hidden ask", () => {
  const quests = [
    { quest: { questId: "a", name: "Envoy", shortName: "envoy", title: "Envoy report" }, ...facts(4, true) },
    { quest: { questId: "b", name: "Pilot", shortName: "pilot", title: "Pilot" }, ...facts(1) },
    { quest: { questId: "failed", name: "Lantern", shortName: "lantern", title: "Lantern" }, ...facts(0, false, true) },
  ];
  const result = projectNeeds([
    ask("d", "a"), ask("z", "a", 1), ask("a", "b"), ask("c", "a"), ask("b", "a"),
  ], [{ id: "setting", createdAt: 2 }], quests);
  expect(result.count).toBe(6);
  expect(result.queue.map(({ kind, item }) => [kind, item.id])).toEqual([
    ["ask", "z"], ["settings", "setting"], ["ask", "b"], ["ask", "a"],
  ]);
  expect(result.more).toEqual([{ questId: "a", name: "Envoy", first: "c", count: 2 }]);
  expect(result.blocked).toEqual([quests[2]]);
  expect(quests[0]).toMatchObject({ state: "Needs you", paused: true });
});
