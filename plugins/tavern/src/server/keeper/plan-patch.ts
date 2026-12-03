import { storedLimits } from "../../shared/limits";
import { planInputFields, type Plan, type PlanPatch } from "../../shared/schema";
import { waypointCheck } from "../../shared/waypoint";
import { StudyRefusal } from "../study-events";
import type { PlanInput } from "./service";

export function assertPlanBase(current: number, basedOn: number) {
  if (basedOn !== current)
    throw new StudyRefusal("plan.stale-version", `Cannot revise plan v${basedOn}: the current version is v${current}.`);
}

const waypointsInput = planInputFields(storedLimits).shape.waypoints;

export function applyPlanPatch(plan: Plan, patch: PlanPatch): PlanInput {
  const { version, createdAt, fromSteer, fromRavenId, ...base } = plan;
  const waypoints = [...base.waypoints];
  const party = [...base.party];
  const draft = { ...base, waypoints, party, changeNote: patch.changeNote };
  const at = (id: string) => {
    const index = waypoints.findIndex(w => w.id === id);
    if (index < 0) throw new Error(`Unknown waypoint ${id} in plan changes.`);
    return index;
  };

  for (const change of patch.changes) {
    switch (change.op) {
      case "set-waypoint": {
        const index = at(change.id);
        waypoints[index] = { ...waypoints[index]!, ...change.fields };
        break;
      }
      case "add-waypoint":
        waypoints.splice(at(change.after) + 1, 0, change.waypoint);
        break;
      case "remove-waypoint":
        waypoints.splice(at(change.id), 1);
        break;
      case "set-plan":
        Object.assign(draft, change.fields);
        break;
      case "set-party":
        if (change.index > party.length) throw new Error(`Unknown party index ${change.index} in plan changes.`);
        party[change.index] = change.entry;
        break;
      case "remove-party":
        if (change.index >= party.length) throw new Error(`Unknown party index ${change.index} in plan changes.`);
        party.splice(change.index, 1);
        break;
    }
  }
  // Validate the resulting actor/check pairs without rewriting legacy waypoints' implicit checks.
  waypointsInput.parse(waypoints.map(w => ({ ...w, check: waypointCheck(w) })));
  return draft;
}
