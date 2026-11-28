import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { expect, it } from "vitest";
import { fireEvent, within } from "@testing-library/react";
import { ReportView } from "../../../src/ui/kit/report-view";
import { ReportCard } from "../../../src/ui/thread/cards";
import { ReportItem } from "../../../src/ui/page/record";
import { QuestPage } from "../../../src/ui/page/quest";
import { QuestMap } from "../../../src/ui/kit/quest-map";
import { openQuestFold } from "../page/quest-page-support";
import { juno, richDetails, registry } from "../page/scenes";

const detail = richDetails.vault!;
const report = { ...detail.reports[0]!, memberThreadId: juno.threadId, confidence: { intent: 90, safe: 60 }, outcome: "The shared grid is ready." };
const estimate = "Member’s own estimate";
const view = () => renderSlot({ component: () => <div className="tavern tv-page">
  <div id="card"><ReportCard report={report} /></div>
  <div id="report"><ReportView report={report} /></div>
  <ul id="history"><ReportItem report={report} detail={detail} registry={registry} /></ul>
  <div id="verdict"><QuestMap quest={detail.quest} mode="live" rowsOnly /></div>
</div> }, {}, {});

it("names confidence as the member's own estimate in chat, full reports and quest report rows", () => {
  const slot = view();
  try {
    const estimates = slot.getAllByRole("group", { name: estimate });
    expect(estimates).toHaveLength(3);
    for (const element of estimates) expect(element.textContent).toMatch(/matches intent 90%.*safe to ship 60%/);
    const verdict = slot.container.querySelector("#verdict")!;
    expect(verdict.textContent).toMatch(/verified|Warden check/i);
    expect(estimates.every(el => !verdict.contains(el))).toBe(true);
  } finally { slot.lifecycle.unmount(); }
});

it("keeps the estimate in the report linked from the verified waypoint", async () => {
  const verified = detail.quest.waypoints.find(waypoint => waypoint.state === "verified")!;
  const slot = renderSlot({ component: () => <div className="tavern tv-page"><QuestPage detail={{ ...detail, reports: [{ ...report, waypointId: verified.id }] }} registry={registry} /></div> }, {}, {});
  try {
    await openQuestFold(slot, /^Progress and risk/);
    const settled = await openQuestFold(slot, /^Settled/);
    const title = settled.getByText(verified.title);
    fireEvent.click(title.closest("summary")!);
    const row = within(title.closest("li")!);
    expect(row.getByText("Verified by Vex")).toBeTruthy();
    expect(row.queryByRole("group", { name: estimate })).toBeNull();
    expect(slot.queryByRole("group", { name: estimate })).toBeNull();
    fireEvent.click(row.getByRole("button", { name: /^Report / }));
    const reports = await slot.findByRole("region", { name: "Reports and evidence" });
    const groups = within(reports).getAllByRole("group", { name: estimate });
    for (const group of groups) expect(group.textContent).toMatch(/matches intent 90%.*safe to ship 60%/);
    expect(within(reports).queryByText("Verified by Vex")).toBeNull();
  } finally { slot.lifecycle.unmount(); }
});

it("credits the Warden, not a maker, when the Keeper recorded the subject", () => {
  const warden = detail.quest.members.find(member => member.classId === "warden")!;
  const waypoint = { ...detail.quest.waypoints[0]!, owner: "this-keeper", ownerMember: null, evidenceCount: 1, state: "verified" as const, checkedBy: [warden.threadId], madeBy: [], verifiedBy: warden.threadId };
  const quest = { ...detail.quest, waypoints: [waypoint], members: [{ ...warden, checkIndependence: "same-family" as const }] };
  const memberCredits = [{ memberThreadId: warden.threadId, madeWaypointIds: [], verifiedWaypointIds: [waypoint.id] }];
  const slot = renderSlot({ component: () => <QuestMap quest={quest} mode="tale" memberCredits={memberCredits} rowsOnly /> }, {}, {});
  try {
    const row = within(slot.getByRole("list", { name: "Waypoints in order" })).getByRole("listitem");
    expect(row.textContent).toMatch(/Subject recorded by the Keeper.*verified.*same-family check \(not independent\)/);
    expect(row.textContent).not.toContain(" made");
  } finally { slot.lifecycle.unmount(); }
});

it.each(["this-keeper", detail.quest.keeperThreadId])("shows an accepted merge's Keeper owner as %s on the map and quest page", async owner => {
  const waypoint = { ...detail.quest.waypoints[0]!, title: "Merge the verified branch into main", owner, ownerMember: null,
    check: "keeper" as const, state: "accepted" as const, checkedBy: [], verifiedBy: null };
  const quest = { ...detail.quest, waypoints: [waypoint] };
  const slot = renderSlot({ component: () => <>
    <QuestMap quest={quest} mode="live" rowsOnly showChecks />
    <QuestPage detail={{ ...detail, quest }} registry={registry} />
  </> }, {}, {});
  try {
    const map = within(slot.getByRole("list", { name: "Waypoints in order" })).getByRole("listitem");
    expect(map.textContent).toMatch(/The Keeper.*Keeper accepts/);
    expect(map.textContent).not.toContain("this-keeper");
    await openQuestFold(slot, /^Progress and risk/);
    const settled = await openQuestFold(slot, /^Settled/);
    const title = settled.getByText(waypoint.title);
    fireEvent.click(title.closest("summary")!);
    const row = within(title.closest("li")!);
    expect(row.getByText("Owner: the Keeper")).toBeTruthy();
    expect(row.getByText(/no Warden check/)).toBeTruthy();
  } finally { slot.lifecycle.unmount(); }
});

it.runIf(process.env.TAVERN_UI_ITEMS_HARNESS === "1")("exports the three report surfaces and the separate waypoint verdicts", () => {
  const slot = view();
  try { process.stdout.write("MEMBER_ESTIMATE=" + JSON.stringify(slot.container.innerHTML) + "\n"); }
  finally { slot.lifecycle.unmount(); }
});
