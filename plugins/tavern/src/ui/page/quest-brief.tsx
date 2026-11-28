import { useMemo } from "react";
import type { BoardQuestDetail } from "../../shared/contract";
import { attentionView } from "../../shared/attention";
import { isCloseEffect } from "../../shared/closing";
import { pullRequestVerified } from "../../shared/pull-request";
import { blockedWaypoint, reviewingWaypoint, settled } from "../../shared/waypoint";
import { questNames, readable } from "../kit";
import { Ago, PageButton, plural, type Registry } from "./common";
import { questStopReason } from "./model";
import { QuestJump, type OpenQuestTarget } from "./quest-progress";
import { QuestUpdates } from "./quest-watch";
import { PageGlyph } from "./glyphs";

const newest = <T,>(items: readonly T[], at: (item: T) => number) => items.reduce<T | undefined>((best, item) => best === undefined || at(item) > at(best) ? item : best, undefined);

export function useBriefFacts(detail: BoardQuestDetail, live: boolean) {
  const { quest } = detail;
  const attention = attentionView(detail.attention);
  const askIds = new Set(attention.items.filter(item => item.kind === "ask").map(item => item.id));
  const asks = detail.asks.filter(ask => askIds.has(ask.id) && ask.state === "open");
  const byId = useMemo(() => new Map(quest.waypoints.map(w => [w.id, w])), [quest.waypoints]);
  const blocked = quest.waypoints.filter(blockedWaypoint);
  const ready = quest.waypoints.filter(reviewingWaypoint);
  const oldest = newest(ready.filter(w => w.reviewWaitingSince !== undefined), w => -w.reviewWaitingSince!);
  const dated = quest.waypoints.filter(w => w.lastProofAt !== undefined);
  const proof = newest(dated.filter(settled), w => w.lastProofAt!);
  const entryProof = newest(dated.filter(w => !settled(w)), w => w.lastProofAt!);
  const active = live ? quest.members.filter(m => m.engagement === "active" && m.role === "member") : [];
  const working = useMemo(() => live ? quest.members.filter(m => m.engagement === "active" && m.role === "member" && m.state === "working" && !m.rangerCheckpointReportId) : [], [live, quest.members]);
  const currentSummaries = (detail.summaries ?? []).filter(s => s.correctedBy === null);
  const change = attention.items.find(item => item.kind === "quest-changed" && !item.seen);
  const replies = attention.items.filter(item => item.kind === "summary" && !item.seen);
  const newReplies = attention.summaries ?? replies.length;
  const reply = newest(replies, item => item.since) ?? newest(currentSummaries.filter(item => !item.seen), item => item.createdAt);
  const decision = attention.items.find(item => item.kind === "decided" && !item.seen && detail.decisions.some(d => d.id === item.id));
  const newDecisions = attention.decided ?? attention.items.filter(item => item.kind === "decided" && !item.seen).length;
  const ask = newest(asks, item => -item.createdAt);
  const activeMember = newest(working, member => member.lastActiveAt ?? -Infinity);
  return { attention, asks, ask, byId, blocked, ready, oldest, proof, entryProof, active, working, activeMember, currentSummaries, change, newReplies, reply, decision, newDecisions };
}

export type BriefDestination = "needs" | "answers" | "progress" | "party" | "decisions" | "manage" | "review" | "history";
export type BriefProps = { detail: BoardQuestDetail; facts: ReturnType<typeof useBriefFacts>; onOpen: OpenQuestTarget; onSection: (id: BriefDestination) => void };

export function QuestBrief({ detail, registry, facts, onOpen, onSection }: BriefProps & { registry: Registry }) {
  const { quest } = detail;
  const { proof } = facts;
  const closing = quest.phase === "done" ? newest(detail.asks.filter(a => a.boardQuestId === quest.id && a.state === "answered" &&
    isCloseEffect(a.effect) && a.effect.draft.planVersion === quest.planVersion && a.answer?.optionId === a.effect.type),
    a => a.answer!.at) : undefined;
  const locations = isCloseEffect(closing?.effect) ? [...new Set(closing.effect.draft.verifiedWork?.map(work => work.location))] : [];
  const landed = detail.pullRequests?.filter(pr => pr.state === "merged" && pullRequestVerified(pr));
  const bases = [...new Set(landed?.map(pr => pr.base))];
  const names = questNames(quest, registry, detail.reports);
  const left = quest.waypoints.filter(w => !settled(w) || w.state === "skipped" || w.state === "waived").length;
  const stopReason = quest.phase === "stopped" && questStopReason(detail);
  const progress = (label: string) => <button type="button" className="lnk-btn act tv-qjump" data-tone="info" onClick={() => onSection("progress")}><PageGlyph name="plan" className="tv-qmark" /><span>{label}</span></button>;
  return <section className="tv-card tv-qbrief" aria-label="Quest brief"><div className="tv-qbrief-grid">
    <div><h3>Outcome</h3>{quest.phase === "done" ? <p data-content>{detail.tale ? readable(detail.tale.outcome, names) : "The Keeper recorded no tale."}</p>
      : <>{stopReason && <p data-content>Reason: {readable(stopReason, names)}</p>}<p>{quest.waypoints.filter(w => w.state === "verified").length} verified, {left} left.</p></>}
      {quest.phase === "done" && <PageButton path={`tale/${quest.id}`} glyph="report" className="btn sm">The tale</PageButton>}
    </div>
    {(locations.length > 0 || !!landed?.length || !!proof) && <div><h3>Where the work landed</h3>{locations.length ? <ul aria-label="Recorded at Conclude">{locations.map(location => <li key={location} data-content>{location}</li>)}</ul>
      : !!landed?.length && <p>{progress(`${plural(landed.length, "verified pull request")} merged into ${bases.join(", ")}`)}</p>}
      {proof && <p><QuestJump kind="waypoint" id={proof.id} onOpen={onOpen} title={proof.title} mark={{ name: "done", tone: "good" }}>Latest proof: {proof.title} <span className="tv-qage">(<Ago at={proof.lastProofAt!} />)</span></QuestJump></p>}
    </div>}
    {(!!detail.tale?.left || left > 0 || quest.phase === "stopped") && <div><h3>What was left</h3>{detail.tale?.left && <p data-content>{readable(detail.tale.left, names)}</p>}
      {(left > 0 || quest.phase === "stopped") && <p>{progress("Open progress and what was left")}</p>}</div>}
    {(facts.newReplies > 0 || facts.newDecisions > 0 || facts.change?.phaseChange) && <div><QuestUpdates facts={facts} onOpen={onOpen} onSection={onSection} /></div>}
  </div></section>;
}
