import type { Plan, Waypoint, WaypointState } from "./schema";

export function waypointCheck(waypoint: Pick<Waypoint, "actor" | "check">) {
  return waypoint.check ?? (waypoint.actor === "user" ? "you" : waypoint.actor === "outside" ? "keeper" : "warden");
}

export function rangerOnlyPlan(plan: Pick<Plan, "party" | "waypoints">) {
  return plan.party.length > 0 && plan.party.every(slot => slot.classId === "ranger" && !slot.permanent) && plan.waypoints.every(w => w.actor === "agent");
}

export const KEEPER_SUBJECT_OWNER = "this-keeper";

export function keeperOwnsWaypoint(waypoint: Pick<Waypoint, "actor" | "owner">, keeperThreadId?: string) {
  return waypoint.actor === "agent" && (waypoint.owner === KEEPER_SUBJECT_OWNER || waypoint.owner === keeperThreadId);
}

export function keeperSubject(waypoint: Pick<Waypoint, "actor" | "check" | "owner">, keeperThreadId?: string) {
  return keeperOwnsWaypoint(waypoint, keeperThreadId) && waypointCheck(waypoint) === "warden";
}

export function waypointLabel(state: WaypointState) {
  switch (state) {
    case "planned": case "todo": return "To do";
    case "doing": return "Doing";
    case "rejected": case "blocked": return "Blocked";
    case "reported": return "Waiting for a check";
    case "verified": case "accepted": case "done": return "Done";
    case "skipped": case "waived": return "Skipped";
  }
}

export function resolutionWords(waypoint: Pick<Waypoint, "actor" | "check"> & { state: WaypointState; acceptedBy?: string | null; resolutionReason?: string | null }) {
  const { state, acceptedBy, resolutionReason } = waypoint;
  const word = state === "accepted" ? `accepted by ${acceptedBy ?? "the Keeper"}; no Warden check` :
    state === "done" ? (waypointCheck(waypoint) === "you" ? "done; marked by you" : "done; no check was planned") : waypointLabel(state).toLowerCase();
  return resolutionReason ? `${word}: ${resolutionReason}` : word;
}

export const verifiedWaypoint = (waypoint: { state: WaypointState }) => waypoint.state === "verified";
export const settled = (waypoint: { state: WaypointState }) =>
  verifiedWaypoint(waypoint) || waypoint.state === "accepted" || waypoint.state === "done" || waypoint.state === "skipped" || waypoint.state === "waived";

export const blockedWaypoint = (w: { state: WaypointState }) => w.state === "blocked" || w.state === "rejected";
export const reviewingWaypoint = (w: { state: WaypointState; readyEvidenceCount?: number }) =>
  !settled(w) && !blockedWaypoint(w) && (w.state === "reported" || (w.readyEvidenceCount ?? 0) > 0);
