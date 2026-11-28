import { expect, it } from "vitest";
import { decisionSchema, waypointSchema } from "../../src/shared/schema";
import { waypointTiming } from "../../src/server/keeper/waypoint-journal";
import { waypointEntry } from "./support";

const waypoint = waypointSchema.parse({ id: "w1", title: "Check the warning lamp", actor: "agent", check: "warden", owner: null, leadTime: null, dependsOn: [], doneWhen: null, optional: false });
const entry = waypointEntry("maker", "quest");

it("dates only submitted evidence awaiting review and does not guess from an edit time", () => {
  expect(waypointTiming(waypoint, "reported", 1, [entry]).reviewWaitingSince).toBeUndefined();
  expect(waypointTiming(waypoint, "reported", 2, [{ ...entry, doneAt: 42 }, { ...entry, doneAt: 31 }, { ...entry, doneAt: 10, evidence: [] }]).reviewWaitingSince).toBe(31);
  expect(waypointTiming(waypoint, "verified", 0, [{ ...entry, doneAt: 42 }]).reviewWaitingSince).toBeUndefined();
});

it("dates a reviewed entry even if other work leaves its waypoint open", () => {
  const verified = { ...entry, status: "verified" as const, doneAt: 20, review: { at: 40, actor: { kind: "agent" as const, threadId: "checker" }, reason: null, evidence: [], previousNote: null, memberEvidenceAt: null } };
  expect(waypointTiming(waypoint, "reported", 1, [verified, { ...entry, doneAt: 25 }])).toEqual({ lastProofAt: 40, reviewWaitingSince: 25 });
  expect(waypointTiming(waypoint, "verified", 0, [{ ...verified, evidence: [] }]).lastProofAt).toBeUndefined();
});

it("uses the timestamp of a valid legacy acceptance, not an old call for open work", () => {
  const accepted = decisionSchema.parse({ id: "accepted", keeperThreadId: "keeper", boardQuestId: "quest", text: "Accept the journal result", why: "The operator confirmed the reading", reversible: true, undone: false, source: "keeper", sourceRef: null, createdAt: 50,
    waypointCall: { waypointId: waypoint.id, planVersion: 1, as: "accepted" } });
  expect(waypointTiming({ ...waypoint, check: "keeper" }, "accepted", 0, [entry], accepted).lastProofAt).toBe(50);
  expect(waypointTiming({ ...waypoint, check: "keeper" }, "todo", 0, [entry], accepted).lastProofAt).toBeUndefined();
});
