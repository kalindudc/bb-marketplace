import { useId, type ReactNode } from "react";
import type { BoardQuestDetail } from "../../shared/contract";
import { pullRequestVerified } from "../../shared/pull-request";
import { keeperOwnsWaypoint, resolutionWords, settled, verifiedWaypoint, waypointCheck, waypointLabel } from "../../shared/waypoint";
import { AlertAction } from "../kit/alert-action";
import { CheckIndependence, GuardPosture, taleFigures, FigureRow } from "../kit";
import { pathChangeWords } from "../kit/rows";
import { PlanChanges } from "../kit/plan-changes";
import { PlacementFacts } from "../kit/placement";
import { WaiverRows } from "../kit/waiver-rows";
import { Ago, CrestOf, PhaseStrip, Section, characterName, type Registry, plural } from "./common";
import { PageGlyph } from "./glyphs";
import { questTargetAnchor, type QuestTarget } from "./model";
import { leftWord, type Waypoint } from "./finished";
import { recordedStop } from "./quest-road";
import { PlanRecord, RecordFold } from "./quest-record";

export const blockedWaypoint = (w: Waypoint) => w.state === "blocked" || w.state === "rejected";
export const reviewingWaypoint = (w: Waypoint) => !settled(w) && !blockedWaypoint(w) && (w.state === "reported" || (w.readyEvidenceCount ?? 0) > 0);
export type OpenQuestTarget = (kind: QuestTarget["kind"], id: string) => void;

export function waypointOwner(w: Waypoint, registry: Registry, keeperName: string, keeperId: string) {
  if (w.actor === "user") return "You";
  if (w.actor === "outside") return w.owner ?? "Outside owner";
  if (keeperOwnsWaypoint(w, keeperId)) return keeperName;
  return w.ownerMember ? characterName(registry, w.ownerMember) : registry.classes.find(c => c.id === w.owner)?.label ?? null;
}

export function QuestJump({ kind, id, onOpen, title, children }: QuestTarget & { onOpen: OpenQuestTarget; title?: string; children: ReactNode }) {
  return <button type="button" className="lnk-btn act tv-qjump" title={title} onClick={() => onOpen(kind, id)}><span>{children}</span></button>;
}

export function QuestProgress({ detail, registry, keeperName, onOpen, finished, review, settledReveal }: {
  detail: BoardQuestDetail; registry: Registry; keeperName: string; onOpen: OpenQuestTarget; finished: boolean; review?: ReactNode; settledReveal?: object;
}) {
  const { quest } = detail;
  const waypoints = new Map(quest.waypoints.map(w => [w.id, w]));
  const members = new Map(quest.members.map(m => [m.threadId, m]));
  const reports = new Map<string, BoardQuestDetail["reports"]>();
  for (const report of detail.reports) if (report.waypointId) {
    const group = reports.get(report.waypointId) ?? [];
    group.push(report);
    reports.set(report.waypointId, group);
  }
  const groups = new Map<string, Waypoint[]>([["Blocked or rejected", []], ["Ready for review", []], [finished ? "Left" : "In progress and waiting", []], ["Settled", []]]);
  for (const w of quest.waypoints) {
    const group = settled(w) ? "Settled" : finished ? "Left" : blockedWaypoint(w) ? "Blocked or rejected" : reviewingWaypoint(w) ? "Ready for review" : "In progress and waiting";
    groups.get(group)!.push(w);
  }
  const dependencies = quest.waypoints.filter(w => w.dependsOn.length > 0);
  const heading = useId();
  const stop = recordedStop(detail);
  return <div className="tv-qstack">
    <PhaseStrip phase={quest.phase} tone={quest.phase === "stopped" ? "bad" : finished ? "done" : undefined} stoppedAt={stop.position} proven={stop.proven} />
    {review}
    {finished && <FigureRow figures={taleFigures(detail)} compact />}
    {quest.outcome === "closed-early" && <Section title="Closed early at your request" count={`${quest.waivers?.length ?? 0} not verified`}><WaiverRows items={quest.waivers ?? []} final /></Section>}
    {!!detail.pullRequests?.length && <Section title="Pull requests" count={plural(detail.pullRequests.length, "pull request")}><ul className="waiver-rows">{detail.pullRequests.map(pr => <li key={pr.id}>
      <a href={pr.url} target="_blank" rel="noreferrer">{pr.url}</a>
      <span className="m">{pr.state}, owner: {pr.owner === "user" ? "You" : pr.owner === quest.keeperThreadId ? keeperName : members.get(pr.owner) ? characterName(registry, members.get(pr.owner)!) : pr.owner}, {pullRequestVerified(pr) ? "head verified" : "head not verified"}</span>
      {pr.closeRequest && <span className="m">{pr.closeRequest.error ? `Could not confirm closure: ${pr.closeRequest.error}` : "Close requested. Check the forge if it is still open."}</span>}
    </li>)}</ul></Section>}
    {!waypoints.size && <p className="tv-empty" data-empty>No waypoints yet.</p>}
    {[...groups].map(([name, items]) => {
      if (!items.length) return null;
      const rows = <ul className="tv-items">{items.map(w => {
        const owner = waypointOwner(w, registry, keeperName, quest.keeperThreadId);
        const state = w.state === "verified" ? "Verified" : w.state === "accepted" ? "Accepted" : w.state === "rejected" ? "Rejected"
          : reviewingWaypoint(w) ? "Awaiting review" : waypointLabel(w.state);
        const checker = w.verifiedBy && members.get(w.verifiedBy);
        const reviewing = assignedChecker(quest, w.id);
        const skipped = detail.tale?.skipped.find(s => s.waypointId === w.id)?.reason;
        const evidence = reports.get(w.id) ?? [];
        return <li key={w.id} data-waypoint-row={w.id} data-stuck={!finished && blockedWaypoint(w) || undefined}>
          <details id={questTargetAnchor({ kind: "waypoint", id: w.id })} className={`tv-qway${blockedWaypoint(w) ? " bad" : ""}`}>
            <summary className="tv-qway-head"><span className="tv-qway-title" data-content>{w.title}</span><span className="tv-qway-state">{state}</span></summary>
            <div className="tv-item">
              {w.ownerMember ? <CrestOf member={w.ownerMember} registry={registry} size={16} /> : <PageGlyph name={w.actor === "user" ? "diamond" : w.actor === "outside" ? "gate" : "wait"} />}
              <span className="tv-item-t">{owner ? <>Owner: {owner}</> : "No one is assigned yet."}</span>
              {w.leadTime && !finished && <span className="m small num">{w.leadTime}</span>}
              <span className="tv-item-s">
                {w.ownerMember && <><CheckIndependence member={w.ownerMember} /><GuardPosture member={w.ownerMember} /></>}
                {w.doneWhen && <span data-content>Done when {w.doneWhen}</span>}
                {verifiedWaypoint(w) ? <span>Verified by {checker ? characterName(registry, checker) : "the Warden"}</span> :
                  <span>{finished ? leftWord(w, skipped) : resolutionWords(w)}{!finished && w.rejectedReason && <> · {w.rejectedReason}</>}</span>}
                {!finished && reviewingWaypoint(w) && <span>{reviewing ? `${characterName(registry, reviewing)} ${reviewing.state === "working" ? "is checking" : "assigned to check"}` : waypointCheck(w) === "keeper" ? `${keeperName} checks` : "No active checker assigned"}{w.reviewWaitingSince !== undefined && <> · submitted <Ago at={w.reviewWaitingSince} /></>}</span>}
                {w.evidenceCount > 0 && <span>{w.evidenceCount} evidence</span>}
                {w.lastProofAt !== undefined && <span>Proof <Ago at={w.lastProofAt} /></span>}
                {w.askId && !finished && <QuestJump kind="ask" id={w.askId} onOpen={onOpen}>Open linked ask</QuestJump>}
              </span>
              {w.gate && <p className="tv-qway-extra">Asked {w.gate.askedWho} via {w.gate.via} <Ago at={w.gate.askedAt} />{w.gate.answer !== null && <> · <q data-content>{w.gate.answer}</q>{w.gate.answeredAt !== null && <> <Ago at={w.gate.answeredAt} /></>}</>}</p>}
              {evidence.length > 0 && <div className="tv-qway-extra">{evidence.map(report => <QuestJump key={report.id} kind="report" id={report.id} onOpen={onOpen}>Report <Ago at={report.createdAt} /></QuestJump>)}</div>}
              {!finished && blockedWaypoint(w) && <AlertAction action={{ kind: "tell", keeperThreadId: quest.keeperThreadId,
                text: `Review the blocked waypoint “${w.title}” in “${quest.title}” and tell me what needs to change before it can continue.` }} />}
              {w.ownerMember && <PlacementFacts placement={w.ownerMember.placement} memberName={characterName(registry, w.ownerMember)} variant="status" />}
            </div>
          </details>
        </li>;
      })}</ul>;
      return name === "Settled" ? <RecordFold key={name} nested id="quest.settled" title="Settled" count={items.length} open={false} reveal={settledReveal}>{rows}</RecordFold>
        : <section className="tv-grp" key={name} aria-label={name}><h3 className="tv-grp-h">{name} <span className="num m">{items.length}</span></h3>{rows}</section>;
    })}
    <RecordFold nested id="quest.dependencies" title="Dependencies" empty={!dependencies.length} aside={dependencies.length ? plural(dependencies.length, "waypoint with prerequisites", "waypoints with prerequisites") : "No prerequisites"} open={false}>
      <section aria-labelledby={heading}><h4 id={heading}>Quest dependencies</h4>{dependencies.length ? <ul className="tv-qdeps">{dependencies.map(w => <li key={w.id}>
        <QuestJump kind="waypoint" id={w.id} onOpen={onOpen}>{w.title}</QuestJump> <span className="m">comes after</span>{" "}
        {w.dependsOn.map((id, i) => <span key={id}>{i > 0 && ", "}{waypoints.has(id) ? <QuestJump kind="waypoint" id={id} onOpen={onOpen}>{waypoints.get(id)!.title}</QuestJump> : "a waypoint no longer on the plan"}</span>)}
      </li>)}</ul> : <p className="tv-empty">No dependency links recorded.</p>}</section>
    </RecordFold>
    <RecordFold nested id="quest.plan" title="Plan and changes" empty={!quest.plan && !detail.plans.length} aside={quest.plan ? `Version ${quest.planVersion}${pathChangeWords(quest) ? ` · ${pathChangeWords(quest)}` : ""}` : "No plan yet"} open={false}>
      {quest.plan && <PlanChanges plan={quest.plan} plans={detail.plans} quest={quest} registry={registry} />}<PlanRecord detail={detail} />
    </RecordFold>
  </div>;
}

export function assignedChecker(quest: BoardQuestDetail["quest"], id: string) {
  return quest.members.find(m => m.checkerWaypointId === id && m.engagement === "active" && m.state !== "failed");
}
