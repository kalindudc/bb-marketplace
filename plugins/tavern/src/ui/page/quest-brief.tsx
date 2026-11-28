import { useId, useMemo } from "react";
import type { BoardQuestDetail } from "../../shared/contract";
import { attentionView } from "../../shared/attention";
import { settled, waypointCheck } from "../../shared/waypoint";
import { buildQuestGraph } from "../kit/quest-map-layout";
import { activeHold, questNames, readable } from "../kit";
import { isCloseEffect } from "../../shared/closing";
import { pullRequestVerified } from "../../shared/pull-request";
import { Ago, PageButton, characterName, plural, type Registry } from "./common";
import { phaseWord, questStopReason } from "./model";
import { blockedWaypoint, assignedChecker, reviewingWaypoint, QuestJump, waypointOwner, type OpenQuestTarget } from "./quest-progress";

const newest = <T,>(items: readonly T[], at: (item: T) => number) => items.reduce<T | undefined>((best, item) => best === undefined || at(item) > at(best) ? item : best, undefined);

export function useBriefFacts(detail: BoardQuestDetail, live: boolean) {
  const { quest } = detail;
  const attention = attentionView(detail.attention);
  const askIds = new Set(attention.items.filter(item => item.kind === "ask").map(item => item.id));
  const asks = detail.asks.filter(ask => askIds.has(ask.id) && ask.state === "open");
  const byId = useMemo(() => new Map(quest.waypoints.map(w => [w.id, w])), [quest.waypoints]);
  const chain = useMemo(() => live && quest.waypoints.length ? buildQuestGraph(quest.waypoints).lit : [], [live, quest.waypoints]);
  const blocked = quest.waypoints.filter(blockedWaypoint);
  const ready = quest.waypoints.filter(reviewingWaypoint);
  const oldest = newest(ready.filter(w => w.reviewWaitingSince !== undefined), w => -w.reviewWaitingSince!);
  const dated = quest.waypoints.filter(w => w.lastProofAt !== undefined);
  const proof = newest(dated.filter(settled), w => w.lastProofAt!);
  const entryProof = newest(dated.filter(w => !settled(w)), w => w.lastProofAt!);
  const active = live ? quest.members.filter(m => m.engagement === "active" && m.role === "member") : [];
  const working = active.filter(m => m.state === "working" && !m.rangerCheckpointReportId);
  const currentSummaries = (detail.summaries ?? []).filter(s => s.correctedBy === null);
  const change = attention.items.find(item => item.kind === "quest-changed" && !item.seen);
  const previous = quest.plan && detail.plans.find(p => p.version === quest.planVersion - 1);
  const oldIds = new Set(previous?.waypoints.map(w => w.id));
  const delta = previous && { added: quest.waypoints.filter(w => !oldIds.has(w.id)).length, removed: previous.waypoints.filter(w => !byId.has(w.id)).length };
  return { attention, asks, byId, chain, blocked, ready, oldest, proof, entryProof, active, working, currentSummaries, change, delta };
}

type Facts = ReturnType<typeof useBriefFacts>;

export type BriefDestination = "needs" | "answers" | "progress" | "party" | "decisions" | "manage" | "review";
type Stopping = { unconfirmed: number; names: string[] };

export function QuestBrief({ detail, registry, keeperName, keeperBusy, facts, onOpen, guardCount, spendHeld, needsOpen, onSection, finished, reviewHeld, stopping }: {
  detail: BoardQuestDetail; registry: Registry; keeperName: string; keeperBusy: boolean; facts: Facts; onOpen: OpenQuestTarget;
  guardCount: number; spendHeld: boolean; needsOpen: boolean; onSection: (id: BriefDestination) => void; finished: boolean;
  reviewHeld: boolean; stopping?: Stopping | null;
}) {
  const heading = useId();
  const { quest } = detail;
  const { asks, blocked, ready, oldest, proof, entryProof, active, working, byId, chain, attention, change, delta } = facts;
  const first = byId.get(chain[0] ?? "");
  const checker = first && assignedChecker(quest, first.id);
  const nextOwner = first && (reviewingWaypoint(first) ? checker ? characterName(registry, checker) : waypointCheck(first) === "keeper" ? keeperName : "waiting for a Warden"
    : waypointOwner(first, registry, keeperName, quest.keeperThreadId));
  const replies = attention.items.filter(item => item.kind === "summary" && !item.seen);
  const newReplies = attention.summaries ?? replies.length;
  const reply = newest(replies, item => item.since) ?? newest(facts.currentSummaries.filter(item => !item.seen), item => item.createdAt);
  const decision = attention.items.find(item => item.kind === "decided" && !item.seen && detail.decisions.some(d => d.id === item.id));
  const newDecisions = attention.decided ?? attention.items.filter(item => item.kind === "decided" && !item.seen).length;
  const showEntry = entryProof && (proof?.lastProofAt === undefined || entryProof.lastProofAt! > proof.lastProofAt);
  const spotlight = newest(working, m => m.lastActiveAt ?? -Infinity);
  const assignment = spotlight && byId.get(spotlight.checkerWaypointId ?? spotlight.waypointId ?? "");
  const trouble = active.filter(m => m.state === "failed" || m.strikes > 0);
  const closing = quest.phase === "done" ? newest(detail.asks.filter(a => a.boardQuestId === quest.id && a.state === "answered" &&
    isCloseEffect(a.effect) && a.effect.draft.planVersion === quest.planVersion && a.answer?.optionId === a.effect.type),
    a => a.answer!.at) : undefined;
  const locations = isCloseEffect(closing?.effect) ? [...new Set(closing.effect.draft.verifiedWork?.map(work => work.location))] : [];
  const landed = finished ? detail.pullRequests?.filter(pr => pr.state === "merged" && pullRequestVerified(pr)) : undefined;
  const bases = [...new Set(landed?.map(pr => pr.base))];
  const names = finished ? questNames(quest, registry, detail.reports) : undefined;
  const left = quest.waypoints.filter(w => !settled(w) || w.state === "skipped" || w.state === "waived").length;
  const stopReason = quest.phase === "stopped" && questStopReason(detail);
  const hold = activeHold(quest);
  const separateHold = hold && !asks.some(a => a.releaseHoldId === hold.id || a.effect?.type === "release-hold" && a.effect.holdId === hold.id);
  const ask = newest(asks, item => -item.createdAt);
  const handBacks = attention.items.filter(item => item.kind === "hand-back").length;
  const rules = attention.items.filter(item => item.kind === "rule").length;
  const otherItems = [
    ...(handBacks ? [plural(handBacks, "hand-back")] : []),
    ...(rules ? [plural(rules, "rule to confirm", "rules to confirm")] : []),
    ...(separateHold ? ["Checker handoff on hold"] : []),
    ...(spendHeld ? ["Spend budget reached"] : []),
  ];
  const phaseChange = change?.phaseChange && <p>Phase changed: {phaseWord(change.phaseChange.from)} to {phaseWord(change.phaseChange.to)}.</p>;
  const planChanged = delta && (delta.added > 0 || delta.removed > 0);
  const jump = (section: BriefDestination, text: string) => <button type="button" className="lnk-btn act tv-qjump" onClick={() => onSection(section)}>{text}</button>;
  const unseen = <div><h3>Unseen for you</h3>
    {newReplies > 0 && <p>{reply ? <QuestJump kind="summary" id={reply.id} onOpen={onOpen} title={reply.title}>Latest answer: {reply.title}{newReplies > 1 && <> ({newReplies} unseen)</>}</QuestJump> : jump("answers", plural(newReplies, "unseen answer"))}</p>}
    {newDecisions > 0 && <p>{decision ? <QuestJump kind="decision" id={decision.id} onOpen={onOpen}>{plural(newDecisions, "unseen decision")}</QuestJump> : jump("decisions", plural(newDecisions, "unseen decision"))}</p>}
    {phaseChange}
    {planChanged && !finished && <p className="m">Latest plan change: {delta.added} added, {delta.removed} removed.</p>}
    {!newReplies && !newDecisions && !phaseChange && !(planChanged && !finished) && <p>You’re caught up.</p>}
  </div>;
  return <section className="tv-card tv-qbrief" aria-labelledby={heading}>
    <h2 id={heading} className="tv-qvisually-hidden">Quest brief</h2>
    {finished ? <div className="tv-qbrief-grid">
      <div><h3>Outcome</h3>{quest.phase === "done" ? <p data-content>{detail.tale ? readable(detail.tale.outcome, names!) : "The Keeper recorded no tale."}</p>
        : <>{stopReason && <p data-content>Reason: {readable(stopReason, names!)}</p>}<p>{quest.waypoints.filter(w => w.state === "verified").length} verified, {left} left.</p></>}
        {quest.phase === "done" && <PageButton path={`tale/${quest.id}`} glyph="report" className="btn sm">The tale</PageButton>}
      </div>
      {(locations.length > 0 || !!landed?.length || !!proof) && <div><h3>Where the work landed</h3>{locations.length ? <ul aria-label="Recorded at Conclude">{locations.map(location => <li key={location} data-content>{location}</li>)}</ul>
        : !!landed?.length && <p>{jump("progress", `${plural(landed.length, "verified pull request")} merged into ${bases.join(", ")}`)}</p>}
        {proof && <p><QuestJump kind="waypoint" id={proof.id} onOpen={onOpen} title={proof.title}>Latest proof: {proof.title} <span className="tv-qage">(<Ago at={proof.lastProofAt!} />)</span></QuestJump></p>}
      </div>}
      {(!!detail.tale?.left || left > 0 || quest.phase === "stopped") && <div><h3>What was left</h3>{detail.tale?.left && <p data-content>{readable(detail.tale.left, names!)}</p>}
        {(left > 0 || quest.phase === "stopped") && <p>{jump("progress", "Open progress and what was left")}</p>}</div>}
      {unseen}
    </div> : <div className="tv-qbrief-grid">
      <div><h3>Needs you and at risk</h3>
        {ask && <p>{needsOpen ? <QuestJump kind="ask" id={ask.id} onOpen={onOpen}>{plural(asks.length, "open ask")}, <span className="tv-qage">oldest <Ago at={ask.createdAt} /></span></QuestJump>
          : <><QuestJump kind="ask" id={ask.id} onOpen={onOpen} title={ask.question}>{ask.question}</QuestJump> <span className="tv-qage">(oldest <Ago at={ask.createdAt} />)</span>{asks.length > 1 && <> {plural(asks.length - 1, "more ask")} waiting.</>}</>}</p>}
        {otherItems.length > 0 && <p>{jump("needs", otherItems.join(", "))}</p>}
        {guardCount > 0 && <p>{jump("manage", plural(guardCount, "recorded guard problem"))}</p>}
        {blocked[0] && <p data-stuck><QuestJump kind="waypoint" id={blocked[0].id} onOpen={onOpen}>{plural(blocked.length, "blocked or rejected waypoint")}</QuestJump></p>}
        {ready.length > 0 && <p>{plural(ready.length, "waypoint")} awaiting review.{oldest && <> <QuestJump kind="waypoint" id={oldest.id} onOpen={onOpen} title={oldest.title}>Oldest submission: {oldest.title} <span className="tv-qage">(<Ago at={oldest.reviewWaitingSince!} />)</span></QuestJump></>}</p>}
        {reviewHeld && <p>{jump("review", "Reviews waiting for you: limit reached")}</p>}
        {!ask && !otherItems.length && !guardCount && !blocked.length && !ready.length && !reviewHeld && <p>Nothing needs you.</p>}
      </div>
      <div><h3>Next on the path</h3>
        {stopping ? <p>The quest is stopping. New work won’t start.</p> : first ? <>
          <p>Next: <QuestJump kind="waypoint" id={first.id} onOpen={onOpen} title={first.title}>{first.title}</QuestJump>{nextOwner && ` (${nextOwner}).`}</p>
          <p>{!nextOwner && "No one is assigned yet · "}{plural(chain.length, "step")} left on the longest path.</p>
        </>
          : <p>{quest.waypoints.length ? "Every step is settled." : "The path isn’t mapped yet."}</p>}
        {proof && <p><QuestJump kind="waypoint" id={proof.id} onOpen={onOpen} title={proof.title}>Latest proof on a finished step: {proof.title} <span className="tv-qage">(<Ago at={proof.lastProofAt!} />)</span></QuestJump></p>}
        {showEntry && <p><QuestJump kind="waypoint" id={entryProof.id} onOpen={onOpen} title={entryProof.title}>Newer proof, step still open: {entryProof.title} <span className="tv-qage">(<Ago at={entryProof.lastProofAt!} />)</span></QuestJump></p>}
      </div>
      {unseen}
      <div><h3>Working now</h3>
        {stopping ? <p>{stopping.unconfirmed ? `${plural(stopping.unconfirmed, "stop")} not confirmed` : "Confirming the last stop"}{stopping.names.length > 0 && <>: {stopping.names.join(", ")}</>}.</p>
          : spotlight ? <p>{characterName(registry, spotlight)}{assignment && <>: <QuestJump kind="waypoint" id={assignment.id} onOpen={onOpen} title={assignment.title}>{assignment.title}</QuestJump></>}{spotlight.lastActiveAt !== null && <> <span className="tv-qage">(active <Ago at={spotlight.lastActiveAt} />)</span></>}{working.length > 1 && <> {jump("party", `${working.length - 1} more working`)}</>}</p>
            : <p>No members working.{keeperBusy && <> {keeperName} is busy.</>}</p>}
        {!stopping && trouble.length > 0 && <p>{jump("party", `${plural(trouble.length, "active member")} with a failure or stale strike`)}</p>}
      </div>
    </div>}
  </section>;
}
