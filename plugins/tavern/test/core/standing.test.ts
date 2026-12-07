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

it("reports an archived Keeper separately, even with blocked steps or open asks", () => {
  const archived = { ...facts, liveness: "Archived", keeperFailed: true, openAsks: 1, blockedSteps: 1 };
  expect(projectStanding(archived).state).toBe("Keeper archived");
  expect(projectStanding({ ...archived, closed: true }).state).toBe("Done");
});

it("distinguishes quiet, blocked and active from the same facts", () => {
  expect(projectStanding({ ...facts, now: 10 * 60_000 })).toMatchObject({ state: "On track", quiet: true });
  expect(projectStanding({ ...facts, now: 1_000, blockedSteps: 1 })).toMatchObject({ state: "Blocked" });
  expect(projectStanding(facts).state).toBe("Blocked");
  expect(projectStanding({ ...facts, blockedMinutes: 90 }).state).toBe("On track");
  expect(projectStanding({ ...facts, keeperActive: true }).state).toBe("On track");
  expect(projectStanding({ ...facts, openSteps: false }).state).toBe("On track");
});

it.each([
  [{ closed: true }, "Done", "Quest closed"],
  [{ closed: true, dropped: true }, "Dropped", "Quest dropped"],
  [{ closed: true, quest: { kind: "outpost" } }, "Retired", "Outpost retired"],
  [{ liveness: "Archived", keeperName: "Thistle" }, "Keeper archived", "Thistle's thread is archived"],
  [{ openAsks: 1 }, "Needs you", "1 ask needs you"],
  [{ openAsks: 2 }, "Needs you", "2 asks need you"],
  [{ paused: true }, "Paused", "Paused by you"],
  [{ paused: true, allPaused: true }, "Paused", "You paused Tavern"],
  [{ keeperFailed: true, keeperName: "Thistle", failure: "the model hit its rate limit" }, "Blocked", "Thistle's last turn failed: the model hit its rate limit"],
  [{ blockedSteps: 1, blockedStep: { text: "Implement chosen fix", notes: "Waiting for a decision" } }, "Blocked", "Step 'Implement chosen fix' is blocked: Waiting for a decision"],
  [{ now: 72 * 60_000, openStepCount: 2 }, "Blocked", "No activity for 1 h 12 min, with 2 open steps"],
  [{ keeperActive: true, keeperName: "Thistle" }, "On track", "Thistle is working"],
  [{ keeperIdle: false, keeperName: "Thistle" }, "On track", "Waiting for Thistle's next turn"],
  [{ now: 0 }, "On track", "Work remains open"],
  [{ openSteps: false }, "On track", "No open steps"],
  [{ quest: { kind: "outpost" }, openSteps: false }, "Idle", "No round is running"],
])("gives %j the reason for %s", (extra, state, reason) => {
  expect(projectStanding({ ...facts, ...extra })).toMatchObject({ state, reason });
});

it.each([
  ["review", "Waiting on review of example/project#123 (3 h)"],
  ["checks", "Waiting on checks for example/project#123 (3 h)"],
  ["merge", "Waiting for example/project#123 to merge (3 h)"],
  ["deploy", "Waiting to deploy example/project#123 (3 h)"],
] as const)("treats %s as an outside wait but not a failure, blocked step or requested change", (kind, reason) => {
  const waiting = { ...facts, now: 3 * 60 * 60_000, waitingWork: { kind, subject: "example/project#123", since: 0 } };
  expect(projectStanding(waiting)).toMatchObject({ state: "On track", reason, quiet: false });
  expect(projectStanding({ ...waiting, changesRequested: "example/other#456" }))
    .toMatchObject({ state: "Blocked", reason: "Changes requested on example/other#456" });
  expect(projectStanding({ ...waiting, keeperFailed: true }).state).toBe("Blocked");
  expect(projectStanding({ ...waiting, blockedSteps: 1 }).state).toBe("Blocked");
});

it("bounds the UTF-8 reason without carrying multiline instructions or raw identifiers", () => {
  const result = projectStanding({ ...facts, blockedSteps: 1, blockedStep: {
    text: "Check thr_testing\nfirst", notes: "待".repeat(100),
  }, reasonBytes: 80 });
  expect(result.reason).toMatch(/^Step 'Check a thread first' is blocked: .*…$/);
  expect(Buffer.byteLength(result.reason)).toBeLessThanOrEqual(80);
});
