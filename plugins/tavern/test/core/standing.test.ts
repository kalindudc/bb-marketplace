import { expect, it } from "vitest";
import { projectStanding } from "../../src/core/standing.ts";

const facts = {
  closed: false, openAsks: 0, paused: false, keeperFailed: false, keeperActive: false, openSteps: true, blockedSteps: 0,
  lastActivityAt: 0, now: 60 * 60_000, blockedMinutes: 60,
};

it("puts Done and Needs you first and keeps the separate pause fact", () => {
  expect(projectStanding({ ...facts, closed: true, openAsks: 1, paused: true }).state).toBe("Done");
  expect(projectStanding({ ...facts, openAsks: 1, paused: true, keeperFailed: true }))
    .toMatchObject({ state: "Needs you", paused: true, keeperFailed: true });
  expect(projectStanding({ ...facts, paused: true, keeperFailed: true }).state).toBe("Blocked");
  expect(projectStanding({ ...facts, paused: true, openSteps: false }).state).toBe("Paused");
});

it("distinguishes quiet, blocked and active from the same facts", () => {
  expect(projectStanding({ ...facts, now: 10 * 60_000 })).toMatchObject({ state: "On track", quiet: true });
  expect(projectStanding({ ...facts, now: 1_000, blockedSteps: 1 })).toMatchObject({ state: "Blocked" });
  expect(projectStanding(facts).state).toBe("Blocked");
  expect(projectStanding({ ...facts, blockedMinutes: 90 }).state).toBe("On track");
  expect(projectStanding({ ...facts, keeperActive: true }).state).toBe("On track");
  expect(projectStanding({ ...facts, openSteps: false }).state).toBe("On track");
});
