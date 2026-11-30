import { hasEndedEngagement } from "../../shared/member-engagement";
import { experimental_useRpcMutation, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { rpcContract, type BoardQuestDetail, type BoardQuestSummary, type Room } from "../../shared/contract";
import { attentionNotes } from "../../shared/attention";
import { settled } from "../../shared/waypoint";
import { QuestAuthority, AskCard, activeHold, questNames, verifiedOf, verifiedWords, stoppingWords as kitStoppingWords, CELLAR, KeeperNoteRows, KeptInMind, OpensMark, QuietNotice, clockTime, vocab, MemberIdentity, PartyPicture as KitPartyPicture, glowVars } from "../kit";
import { DecidedForYou, KIND, heldTitles } from "./asks";
import { ArchiveReceiptLine, ArchivedList, FinishedRow, finishedQuests, useArchive } from "./archive";
import { Ago, CrestOf, MemberLink, PageButton, PhaseStrip, Section, SegFilter, StateMark, ThreadButton, characterName, classLabel, type Registry, plural } from "./common";
import { PageGlyph } from "./glyphs";
import { durationWords, stopperOf, endedCounts, isFinished, keeperStatus, phaseWord, questTargetAnchor, recordedAskAnchor, visibleMembers, type QuestTarget } from "./model";
import { MemberSchedules } from "../kit/member-schedules";
import { CheckerHold } from "./hold";
import { usePanelState } from "./panel-state";
import { Guardrails, History, OlderDecisions, ReportItem, RuleRow, useHistoryLines } from "./record";
import { RavenOrigin } from "./ravens";
import { CreditCard } from "./finished";
import { AsksRecord, RecordFold, RulesAndAnchor } from "./quest-record";
import { QuestBrief, useBriefFacts, type BriefDestination } from "./quest-brief";
import { QuestProgress } from "./quest-progress";
import { QuestChart } from "./quest-chart";
import { recordedStop } from "./quest-road";
import { QuestProof, QuestWatch } from "./quest-watch";
import { QuestSpend } from "./quest-spend";
import { QuestRename } from "./quest-rename";
import { QuestSummaries, usePhaseVisit } from "./summaries";
import { LeadChainRows } from "../thread/lead-chain-rows";
import { SideQuestParentLink } from "../kit/side-quest";
import { guardAlerts } from "../kit/guard-alerts";
import "./quest-page.css";

/** The stopping words the page and its tests share: how many stops wait on a confirmation. */
export const stoppingWords = (unconfirmed: number) => `Stopping · ${kitStoppingWords({ stopUnconfirmed: unconfirmed })}`;
function AllowReview({ id }: { id: string }) {
  const action = experimental_useRpcMutation({ contract: rpcContract, method: "allowReview" });
  return <><button type="button" className="btn" data-qreview-allow onClick={() => { void action.mutate({ id }).catch(() => {}); }}>Allow one more review</button>{action.error && <span role="alert">{action.error.message}</span>}</>;
}
function QuestHold({ quest }: { quest: BoardQuestSummary }) {
  const hold = experimental_useRpcMutation({ contract: rpcContract, method: "holdBoardQuest" });
  const resume = experimental_useRpcMutation({ contract: rpcContract, method: "resumeBoardQuest" });
  const action = quest.phase === "held" ? resume : hold;
  return <><button type="button" className="btn" onClick={() => { void action.mutate({ id: quest.id }).catch(() => {}); }}>{quest.phase === "held" ? "Resume" : "Hold"}</button>{action.error && <span role="alert">{action.error.message}</span>}</>;
}
const PHASE_RANK = (phase: string) => phase === "stopped" || phase === "done" ? 2 : phase === "stopping" ? 1 : 0;

/**
 * Stop, then while the server confirms each member's stop: what is still running, when Tavern last tried, and a quiet Retry now.
 * A stop call's own answer counts until the page's data catches up, and never moves the quest backwards.
 */
function useStopQuest({ detail, registry }: { detail: BoardQuestDetail; registry: Registry }) {
  const [armed, setArmed] = useState(false);
  const [answer, setAnswer] = useState<{ phase: "stopping" | "stopped"; unconfirmed: number; at: number } | null>(null);
  const [reason, setReason] = useState("");
  const reasonId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = () => { setArmed(false); trigger.current?.focus(); };
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stopBoardQuest" });
  const quest = detail.quest;
  const call = async (why: string | null) => { try { const out = await stop.mutate({ id: quest.id, reason: why }); setAnswer({ ...out, at: Date.now() }); setArmed(false); } catch { /* The refusal shows below; the confirmation stays open. */ } };
  const ahead = answer && PHASE_RANK(answer.phase) > PHASE_RANK(quest.phase);
  const phase = ahead ? answer.phase : quest.phase;
  if (phase === "stopped" && quest.phase !== "stopped") return { button: <StateMark tone="bad">Stopped</StateMark>, confirm: null, stopping: null };
  if (phase === "done" || phase === "stopped") return { button: null, confirm: null, stopping: null };
  const problem = stop.error && <p role="alert" className="tavern problem">Could not stop: {stop.error.message}</p>;
  if (phase === "stopping") {
    const pending = quest.members.filter((m) => m.engagement === "stopping" || m.engagement === "archived" && !!m.stopError);
    /** Hires that were cancelled before they bound to a thread, which Tavern hasn't confirmed ended: no thread to open, so a title and its class. */
    const hires = quest.stopPendingHires ?? [];
    const fresher = answer && answer.at >= quest.updatedAt;
    const unconfirmed = fresher || ahead ? answer!.unconfirmed : quest.stopUnconfirmed ?? pending.length;
    const since = quest.stoppingSince ?? (ahead ? answer!.at : null);
    const tried = answer && !ahead ? <span className="m small" role="status">Tried again at {clockTime(answer.at)}: {answer.phase === "stopped" ? "every stop confirmed" : `${plural(answer.unconfirmed, "stop")} not confirmed`}.</span> : null;
    return {
      button: null,
      stopping: { unconfirmed, since },
      confirm: <><section className="tavern tv-stopping" aria-labelledby="tv-stopping-h">
        <header className="tv-stopping-h"><PageGlyph name="stop" /><h2 id="tv-stopping-h">{unconfirmed > 0 ? `${plural(unconfirmed, "stop")} not confirmed` : "Confirming the last stop"}</h2><span className="tv-sp" />
          <button type="button" className="btn sm" disabled={stop.isPending} onClick={() => void call(null)} title="Ask every member that hasn’t confirmed to stop again, now">{stop.isPending ? "Retrying…" : "Retry now"}</button></header>
        {pending.length > 0 && <ul className="tv-stopping-l" aria-label="Members whose stop isn’t confirmed">{pending.map((m) => <li key={m.threadId} data-stuck={!!m.stopError || undefined}>
          <MemberLink member={m} registry={registry} size={18} sub={<span className="m small">{m.lastStopAttemptAt ? `last tried ${clockTime(m.lastStopAttemptAt)}` : "not tried yet"}</span>} />
          {m.stopError && <p className="m small tv-stopping-e" data-content>{m.stopError}</p>}
        </li>)}</ul>}
        {hires.length > 0 && <ul className="tv-stopping-l" aria-label="Hires whose stop isn’t confirmed">{hires.map((h) => { const cls = classLabel(registry, h.classId); return <li key={h.token} className="tv-stopping-hire">
          <PageGlyph name="hire" size={18} /><span><b>Unconfirmed hire:</b> <span data-content>{h.title}</span> <span className="m small">· {cls ? cls.label : h.classId} · no thread yet</span></span>
        </li>; })}</ul>}
        <p className="m small">The quest takes no new work while it stops. Tavern keeps retrying, and asks you if a stop isn’t confirmed within 2 minutes.</p>
        {tried}
      </section>{problem}</>,
    };
  }
  const live = quest.members.filter((m) => !hasEndedEngagement(m)).length;
  const act = () => call(reason.trim() || null);
  return {
    button: <button type="button" ref={trigger} className="btn danger" aria-expanded={armed} onClick={() => setArmed(!armed)}><PageGlyph name="stop" /><span>Stop quest</span></button>,
    stopping: null,
    confirm: <>{armed && <div className="tavern problem tv-stop" role="group" aria-label="Confirm stopping quest" onKeyDown={event => { if (event.key === "Escape") cancel(); }}><PageGlyph name="stop" /><span className="tv-sp"><b>Stop every thread of “{detail.quest.short}” now?</b> This halts {live} member thread{live === 1 ? "" : "s"} without a model. Other board quests keep running.</span><span className="tv-stop-why"><label htmlFor={reasonId}>Reason (optional, kept in the quest’s record)</label><input id={reasonId} type="text" className="tv-text" maxLength={500} value={reason} disabled={stop.isPending} onChange={(event) => setReason(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void act(); }} /></span><button type="button" className="btn danger" disabled={stop.isPending} onClick={() => void act()}>{stop.isPending ? "Stopping…" : "Yes, stop this quest"}</button><button type="button" className="btn" disabled={stop.isPending} onClick={cancel}>Keep running</button></div>}{problem}</>,
  };
}

function CellarQuest({ quest }: { quest: BoardQuestDetail["quest"] }) {
  const archive = useArchive();
  const mutation = experimental_useRpcMutation({ contract: rpcContract, method: "deleteBoardQuest" });
  const navigate = useBbNavigate();
  const [armed, setArmed] = useState(false);
  const pending = archive.pending || mutation.isPending;
  const remove = async () => {
    try { await mutation.mutate({ id: quest.id }); navigate.toPluginPanel("tavern", { subPath: "archive" }); }
    catch { /* The refusal leaves the confirmation open. */ }
  };
  const down = archive.hidden.has(quest.id) || !!quest.archivedAt && !archive.shown.has(quest.id);
  return <div className="tavern"><div className="tv-gacts">
    <button type="button" className="btn" disabled={pending} onClick={() => void (down ? archive.restore([quest]) : archive.archive([quest]))}>{down ? CELLAR.restore : CELLAR.send}</button>
    <button type="button" className="btn danger" aria-expanded={armed} disabled={pending} onClick={() => setArmed(!armed)}>Delete</button>
  </div>{armed && <div className="tv-stop problem" role="group" aria-label="Confirm deleting quest"><span>Delete this quest? It leaves the board, the cellar and the map, and its threads are archived. You can restore it from the cellar's Deleted view.</span><button type="button" className="btn danger" disabled={pending} onClick={() => void remove()}>Delete</button><button type="button" className="btn" disabled={pending} onClick={() => setArmed(false)}>Cancel</button></div>}{mutation.error && <p role="alert">Could not delete: {mutation.error.message}</p>}<ArchiveReceiptLine api={archive} /></div>;
}

type Fold = Exclude<BriefDestination, "review"> | "work";
type Jump = QuestTarget | { kind: "section"; id: Fold | "settled" } | { kind: "hand-back" | "review"; id: string };
const HOME: Record<Exclude<Jump["kind"], "section">, Fold> = {
  ask: "needs", "hand-back": "needs", summary: "answers", waypoint: "progress", review: "progress", decision: "decisions", report: "work",
};
const foldOf = (jump: Jump): Fold => jump.kind === "section" ? jump.id === "settled" ? "progress" : jump.id : HOME[jump.kind];
const isStoredTime = (time: unknown): time is number => typeof time === "number" && Number.isFinite(time);

/** The live map and the record it links to. Returned and stopped quests open on their receipt. */
export function QuestPage({ detail, registry, room, summaryId, askId, target, recheck }: { detail: BoardQuestDetail; registry: Registry; room?: Room; summaryId?: string; askId?: string; target?: QuestTarget; recheck?: () => unknown }) {
  const navigate = useBbNavigate();
  const { quest } = detail;
  const page = useRef<HTMLDivElement>(null);
  const heading = useId();
  const finished = isFinished(quest.phase);
  const stop = useStopQuest({ detail, registry });
  const canWork = !finished && !stop.stopping && quest.archivedAt === null && quest.deletedAt == null;
  const facts = useBriefFacts(detail, canWork);
  const keeper = room?.keepers.find(k => k.member.threadId === quest.keeperThreadId);
  const keeperName = keeper ? characterName(registry, keeper.member) : "the Keeper";
  const status = keeper ? keeperStatus(keeper) : null;
  const seat = quest.leadChain?.seat;
  const lead = seat && room?.keepers.find(k => k.member.threadId === seat.parentKeeperThreadId);
  const leadName = lead ? characterName(registry, lead.member) : "the lead Keeper";
  const routedKind = target?.kind ?? (askId ? "ask" : summaryId ? "summary" : null);
  const routedId = target?.id ?? askId ?? summaryId;
  const routeJump = useMemo((): QuestTarget | null => routedKind && routedId ? { kind: routedKind, id: routedId } : null, [routedKind, routedId]);
  const [local, setLocal] = useState<{ route: QuestTarget | null; jump: Jump; reveals: Partial<Record<Fold | "settled", Jump>> }>();
  const visit = local && local.route === routeJump ? local : undefined;
  const jump = visit?.jump ?? routeJump;
  const isSettledTarget = (request: Jump) => {
    if (request.kind === "section" && request.id === "settled") return true;
    const waypoint = request.kind === "waypoint" && facts.byId.get(request.id);
    return !!waypoint && settled(waypoint);
  };
  const reveal = (fold: Fold | "settled") => visit?.reveals[fold] ?? (routeJump &&
    (fold === "settled" ? isSettledTarget(routeJump) : foldOf(routeJump) === fold) ? routeJump : undefined);
  const revealTarget = (request: Jump) => setLocal({ route: routeJump, jump: request,
    reveals: { ...visit?.reveals, [foldOf(request)]: request, ...(isSettledTarget(request) && { settled: request }) } });
  const onOpen = (kind: QuestTarget["kind"], id: string) => revealTarget({ kind, id });
  const onSection = (id: BriefDestination) => revealTarget(id === "review" ? { kind: "review", id: quest.id } : { kind: "section", id });
  const [promisesMore, setPromisesMore] = usePanelState("quest.promises.more", false);
  const [factsMore, setFactsMore] = usePanelState("quest.facts.more", false);
  const [decisionsMore, setDecisionsMore] = usePanelState("quest.decisions.more", false);
  const handBacks = attentionNotes(facts.attention);
  const keptNotes = (detail.notes ?? []).filter(n => n.kind !== "waiting-on-user");
  const [openedAsks, setOpenedAsks] = useState<ReadonlySet<string>>(new Set());
  const seenReceipts = detail.asks.filter(a => openedAsks.has(a.id) && (a.state === "answered" || a.state === "defaulted"));
  const pastAsks = detail.asks.filter(a => a.state !== "open" && !seenReceipts.includes(a));
  const visibleAsks = [...facts.asks, ...seenReceipts];
  const spendHeld = canWork && !!quest.spendBudget?.reached;
  const guardCount = (detail.scopes ?? []).reduce((count, scope) => count + guardAlerts(scope).filter(alert => !alert.askId || !facts.asks.some(a => a.id === alert.askId)).length, 0);
  const need = facts.attention.needYou;
  const proposed = detail.rules.filter(rule => !rule.active && rule.source === "keeper-proposed");
  const activeHandoff = activeHold(quest);
  const hasNeeds = need > 0 || !!activeHandoff || spendHeld || facts.asks.length > 0 || proposed.length > 0 || handBacks.length > 0;
  const showCurrentAsks = hasNeeds || seenReceipts.length > 0;
  const [needsClosedAt, setNeedsClosedAt] = usePanelState<number | null>(`quest:${quest.id}.needs.closedAt`, null, isStoredTime);
  const [needsDismissed, setNeedsDismissed] = useState<Jump>();
  const needsReveal = reveal("needs");
  const latestAsk = facts.asks.reduce((latest, ask) => Math.max(latest, ask.createdAt), 0);
  const needsOpen = showCurrentAsks && (
    !!needsReveal && needsDismissed !== needsReveal || needsClosedAt === null || latestAsk > needsClosedAt
  );
  const changeNeeds = (open: boolean) => {
    setNeedsClosedAt(open ? null : Math.max(Date.now(), latestAsk));
    if (!open) setNeedsDismissed(needsReveal);
  };
  const members = new Map([...(room ? visibleMembers(room) : []), ...quest.members].map(m => [m.threadId, m]));
  const names = useMemo(() => questNames(quest, registry, detail.reports), [quest, registry, detail.reports]);
  const stopper = finished ? stopperOf(detail.events, quest.id, { name: id => names.threadNames?.get(id) ?? null }) : null;
  const decisions = useMemo(() => [...detail.decisions].sort((a, b) => b.createdAt - a.createdAt), [detail.decisions]);
  const history = useHistoryLines(detail, registry, room);
  usePhaseVisit(detail.visitChangeId);

  useEffect(() => {
    if (!jump || jump.kind === "summary") return;
    const frame = requestAnimationFrame(() => {
      const root = page.current;
      if (!root) return;
      const node = jump.kind === "section" ? root.querySelector<HTMLButtonElement>(`[data-fold="quest.${jump.id}"] button`)
        : jump.kind === "decision" ? [...root.querySelectorAll<HTMLElement>("[data-decision]")].find(row => row.dataset.decision === jump.id)?.querySelector("button")
        : jump.kind === "hand-back" ? root.querySelector<HTMLElement>("[data-quest-handbacks]")
        : jump.kind === "review" ? root.querySelector<HTMLElement>("[data-qreview-allow]")
        : document.getElementById(questTargetAnchor(jump as QuestTarget)) ?? (jump.kind === "ask" ? document.getElementById(recordedAskAnchor(jump.id)) : null);
      if (node instanceof HTMLDetailsElement) node.open = true;
      const destination = node instanceof HTMLDetailsElement ? node.querySelector("summary") : node;
      destination?.scrollIntoView?.({ block: "nearest" });
      destination?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [jump]);

  const reviewAtLimit = canWork && !!room && room.review.waiting >= room.review.budget;
  const review = !finished && room && <div className="tv-qreview"><span>Reviews waiting for you: <b className="num">{room.review.waiting} of {room.review.budget}</b></span>
    {reviewAtLimit && <AllowReview id={quest.id} />}
  </div>;
  const answers = detail.summaryCounts?.current ?? facts.currentSummaries.length;
  const missing = routedId && jump === routeJump && routedKind !== "summary" && (
    routedKind === "ask" ? !visibleAsks.some(a => a.id === routedId) && !pastAsks.some(a => a.id === routedId)
    : routedKind === "waypoint" ? !facts.byId.has(routedId)
    : routedKind === "decision" ? !decisions.some(d => d.id === routedId)
    : !detail.reports.some(r => r.id === routedId)
  );
  const briefSteers = new Map(quest.briefSteers?.map(steer => [steer.memberThreadId, steer]));
  const settledCount = quest.waypoints.filter(settled).length;
  const verification = finished ? verifiedOf(quest) : null;
  const pastReveal = needsReveal?.kind === "ask" && pastAsks.some(a => a.id === needsReveal.id) ? needsReveal : undefined;
  const needsCount = <><span aria-hidden="true">· </span>{need}</>;
  const pastAsksFold = pastAsks.length > 0 && <RecordFold id="quest.asks" nested={showCurrentAsks} title="Past asks" mark={{ name: "tick", tone: "info" }} count={<><span aria-hidden="true">· </span>{pastAsks.length}</>} open={false} reveal={pastReveal}>
    <AsksRecord asks={pastAsks} onAsk={id => onOpen("ask", id)} />
  </RecordFold>;
  const answerReveal = reveal("answers");
  const reportReveal = reveal("work");
  const eventCount = history.reduce((count, line) => count + (line.repeats ?? 1), 0);
  const roadStop = useMemo(() => recordedStop(detail), [detail]);
  return <div className={`tv-quest tv-quest-folds ${finished ? "tv-record" : ""}`} data-phase={quest.phase} ref={page}>
    <header className="tv-ghead tv-qhead glow" style={glowVars(quest.id)}>
      <div className="tv-gh-l">
        <h1 className="tv-qtitle" data-content>{quest.title}</h1>
        {seat && <SideQuestParentLink parent={seat} />}
        {(quest.pendingRavenId ?? quest.plan?.fromRavenId ?? quest.originRavenId) && <RavenOrigin id={(quest.pendingRavenId ?? quest.plan?.fromRavenId ?? quest.originRavenId)!} />}
        <PhaseStrip phase={stop.stopping ? "stopping" : quest.phase} tone={quest.phase === "stopped" ? "bad" : finished ? "done" : undefined} stoppedAt={roadStop.position} proven={roadStop.proven} />
        <div className="tv-facts">
          {finished ? <><StateMark tone={quest.phase === "done" ? "done" : "bad"}>{quest.phase === "done" ? "Returned" : stopper ? `Stopped by ${stopper}` : "Stopped"}</StateMark><span>{quest.phase === "done" ? "Took" : "Stopped after"} {durationWords((quest.endedAt ?? quest.updatedAt) - quest.createdAt)}</span></>
            : stop.stopping ? <StateMark tone="warn">{stoppingWords(stop.stopping.unconfirmed)}{stop.stopping.since != null && <> since {clockTime(stop.stopping.since)}</>}</StateMark>
            : quest.phase === "held" ? <StateMark tone="you">{quest.move.text.replace(/ · Resume$/, "")}</StateMark> : <span>{phaseWord(quest.phase)}</span>}
          {verification && <span>path <b className="num">{verifiedWords(verification)}</b></span>}
          {quest.waypoints.length > 0 && <span className="tv-qsettled"><span aria-hidden="true">·</span><span className="num">{settledCount} of {quest.waypoints.length} settled</span><progress aria-hidden="true" value={settledCount} max={quest.waypoints.length} /></span>}
          {!finished && <span><span aria-hidden="true">·</span> updated <Ago at={quest.updatedAt} /></span>}
          {keeper?.archived && <span>Thread archived</span>}
        </div>
        {!finished && keeper && !keeper.archived && <QuietNotice threadId={keeper.member.threadId} since={keeper.quietSince} />}
      </div>
      <div className="tv-gacts">
        {canWork && quest.phase !== "closing" && <QuestHold quest={quest} />}
        {stop.button}
        {keeper && status && !keeper.archived && !finished ? <MemberLink member={keeper.member} registry={registry} size={20} sub={<StateMark tone={status.tone}>{status.label}</StateMark>} />
          : <ThreadButton id={quest.keeperThreadId} name={keeper ? keeperName : "the Keeper"} label={keeper ? `Open ${keeperName}’s thread` : "Open the Keeper’s thread"} quiet={finished || !!keeper?.archived} />}
        {seat && <button type="button" className={finished || lead?.archived ? "lnk-btn act" : "btn pri"} onClick={() => navigate.toThread(seat.parentKeeperThreadId)}><PageGlyph name="thread" />Talk to {leadName}<OpensMark /></button>}
      </div>
    </header>
    {stop.stopping ? <section aria-label="Quest brief">{stop.confirm}</section> : stop.confirm}
    {missing && <p className="tv-problem" role="status">That {routedKind} is not in the current quest record.{routedKind === "decision" && <> Check the older decisions below.</>}</p>}
    {finished ? <QuestBrief detail={detail} registry={registry} facts={facts} onOpen={onOpen} onSection={onSection} /> : !stop.stopping && <>
      <QuestWatch detail={detail} facts={facts} registry={registry} keeperName={keeperName} keeperBusy={status?.word === "busy"} onOpen={onOpen} onSection={onSection}
        reviewHeld={reviewAtLimit && !!quest.reviewHoldAskId} spendHeld={spendHeld} guardCount={guardCount} canWork={canWork} needsOpen={needsOpen} />
    </>}
    {!stop.stopping && <QuestChart key={quest.id} quest={quest} finished={finished} working={facts.working} onOpen={onOpen} onWalked={() => revealTarget({ kind: "section", id: "settled" })} />}
    <section className="tv-qstack" aria-labelledby={heading}><h2 className="tv-qvisually-hidden" id={heading}>Quest details</h2>
      {showCurrentAsks ? <RecordFold id="quest.needs" title={hasNeeds ? "Needs you" : "Recent ask receipts"} mark={{ name: "you", tone: hasNeeds ? "you" : "good" }} count={hasNeeds ? needsCount : seenReceipts.length} open={false} state={{ open: needsOpen, change: changeNeeds }}>
        <CheckerHold quest={quest} asks={facts.asks} />
        {spendHeld && <QuestSpend id={quest.id} editable expanded />}
        {handBacks.length > 0 && <div className="tv-grp" tabIndex={-1} data-quest-handbacks><KeeperNoteRows notes={handBacks} label="Handed back to you" /></div>}
        {proposed.length > 0 && <ul className="tv-rules">{proposed.map(rule => <RuleRow key={rule.id} rule={rule} />)}</ul>}
        {visibleAsks.length > 0 && <div className="tv-asks">{visibleAsks.map(ask => {
          const askQuest = ask.boardQuestId === quest.id ? quest : ask.boardQuestId ? room?.keepers.flatMap(k => k.boardQuests).find(q => q.id === ask.boardQuestId) : undefined;
          const holds = heldTitles(ask, askQuest);
          return <details key={ask.id} id={questTargetAnchor({ kind: "ask", id: ask.id })} onToggle={event => { if (event.currentTarget.open) setOpenedAsks(set => set.has(ask.id) ? set : new Set([...set, ask.id])); }} className={`tv-ask-disclosure ${ask.kind === "blocker" ? "blk" : ""}`}><summary className="tv-askrow"><PageGlyph name={ask.kind === "blocker" ? "fail" : "you"} size={13} className="tv-askrow-g" /><span className="tv-askrow-t"><span className="tv-askrow-q" data-content>{ask.question}</span><span className="tv-askrow-s">{KIND[ask.kind]} · {holds.length ? `holds ${holds.join(", ")}` : ask.why}</span></span><span className="tv-askrow-a"><Ago at={ask.createdAt} /></span></summary>{openedAsks.has(ask.id) && <AskCard ask={ask} via="page" headless />}</details>;
        })}</div>}
        {pastAsksFold}
      </RecordFold> : pastAsksFold || <RecordFold id="quest.needs" title="Needs you" mark={{ name: "you", tone: "info" }} count={needsCount} open={false} empty>{null}</RecordFold>}
      <RecordFold id="quest.answers" title="Answers" mark={{ name: "report", tone: "info" }} count={plural(answers, "answer")} aside={facts.attention.summaries ? `${facts.attention.summaries} unseen` : undefined} open={false} reveal={reveal("answers")}>
        <QuestSummaries detail={detail} focusId={answerReveal?.kind === "summary" ? answerReveal.id : undefined} focusRequest={answerReveal} onAsk={id => onOpen("ask", id)} onHandBack={id => revealTarget({ kind: "hand-back", id })} />
      </RecordFold>
      <RecordFold id="quest.progress" title="Progress and risk" mark={{ name: "plan", tone: facts.blocked.length ? "bad" : facts.ready.length ? "warn" : "info" }} aside={quest.waypoints.length ? `${plural(quest.waypoints.length - settledCount, "waypoint")} open · ${facts.ready.length} awaiting review` : "No waypoints yet"} open={false} reveal={reveal("progress")}>
        <QuestProgress detail={detail} registry={registry} keeperName={keeperName} onOpen={onOpen} finished={finished} review={review} proof={!finished && !stop.stopping && <QuestProof facts={facts} onOpen={onOpen} />} settledReveal={reveal("settled")} />
      </RecordFold>
      <RecordFold id="quest.history" title="Latest activity" mark={{ name: "phase", tone: "info" }} count={plural(eventCount, "event")} empty={!eventCount} aside={history[0] ? <>Latest <Ago at={history[0].at} /></> : undefined} open={false} reveal={reveal("history")}>
        <History detail={detail} registry={registry} room={room} bare onOpen={onOpen} />
      </RecordFold>
      <RecordFold id="quest.party" title="Party" mark={{ name: "party", tone: facts.working.length ? "good" : "info" }} count={plural(quest.members.length, "member")} empty={!quest.members.length && !seat && !quest.leadChain?.children.length} aside={!finished ? `${facts.working.length} working now` : undefined} open={false} reveal={reveal("party")}>
        {finished ? <div className="tv-credits-w"><ol className="tv-credits n-1">{quest.members.map((member, i) => <CreditCard identity key={member.threadId} member={member} index={i} detail={detail} registry={registry} />)}</ol></div>
          : <KitPartyPicture members={quest.members} registry={registry} quests={[quest]} renderMember={(member, summary) => <><div className="tv-party-identity"><CrestOf member={member} registry={registry} size={20} /><MemberIdentity member={member} registry={registry} compact briefSteer={briefSteers.get(member.threadId)} scope={detail.scopes?.find(s => s.threadId === member.threadId)} violations={detail.violations?.filter(v => v.threadId === member.threadId)} /><button type="button" className="lnk-btn act" onClick={() => navigate.toThread(member.threadId)} aria-label={`Open ${characterName(registry, member)}’s thread`} title={summary}><OpensMark /></button></div>{member.permanent?.schedules?.length ? <MemberSchedules member={member} controls /> : null}</>} />}
        <LeadChainRows chain={quest.leadChain} showParent={false} />
      </RecordFold>
      <RecordFold id="quest.decisions" title="Decided for you" mark={{ name: "told", tone: "info" }} count={plural(detail.decisionsTotal ?? decisions.length, "decision")} empty={!decisions.length && !detail.decisionsNextCursor} aside={facts.attention.decided ? `${facts.attention.decided} unseen` : undefined} open={false} reveal={reveal("decisions")}>
        <DecidedForYou headless decisions={decisions} limit={reveal("decisions")?.kind === "decision" ? undefined : 3} expanded={decisionsMore} onExpandedChange={setDecisionsMore} readOnly={finished} />
        {!decisions.length && <p className="tv-empty">Nothing decided for you yet.</p>}
        {detail.decisionsNextCursor && <ol className="tv-li-list"><OlderDecisions keeperThreadId={quest.keeperThreadId} boardQuestId={quest.id} cursor={detail.decisionsNextCursor} /></ol>}
      </RecordFold>
      <RecordFold id="quest.work" title="Work record" mark={{ name: "file", tone: "info" }} empty={!detail.reports.length && !keptNotes.length} aside={`${plural(detail.reports.length, "loaded report")} · ${plural(keptNotes.length, "note")}`} open={false} reveal={reveal("work")}>
        <Section title="Reports and evidence" level={3}>{detail.reports.length ? <ul className="tv-items">{detail.reports.map(r => <ReportItem key={r.id} report={r} detail={detail} registry={registry} reveal={reportReveal?.kind === "report" && reportReveal.id === r.id ? reportReveal : undefined} />)}</ul> : <p className="tv-empty">No reports were filed.</p>}</Section>
        <RecordFold id="quest.kept" nested title="Kept in mind" mark={{ name: "pin", tone: "info" }} count={plural(keptNotes.filter(n => n.state === "open").length, "note")} open={false}>
          <KeptInMind headless notes={keptNotes} newestFirst folds={{ promises: [promisesMore, setPromisesMore], facts: [factsMore, setFactsMore] }} />
        </RecordFold>
      </RecordFold>
      <RecordFold id="quest.manage" title="Manage quest" mark={{ name: "gate", tone: "info" }} aside={finished ? "Authority, spend and cellar" : spendHeld ? "Authority, guardrails and names" : "Authority, guardrails, spend and names"} open={false} reveal={reveal("manage")}>
        <div className="tv-qstack">
          {quest.archivedAt === null && quest.deletedAt == null && <QuestRename quest={quest} />}
          {!spendHeld && <QuestSpend id={quest.id} editable={canWork} expanded />}
          <RecordFold nested id="quest.guards" title="Guardrails" mark={{ name: "shield", tone: guardCount ? "bad" : "info" }} count={plural(detail.violations?.length ?? 0, "recorded violation")} open={false}>
            <Guardrails detail={detail} registry={registry} members={members} recheck={recheck} bare compact={!finished} />
          </RecordFold>
          <QuestAuthority questId={quest.id} budgetHere={false} reviewHere={false} />
          <RecordFold nested id="quest.rules" title="Standing rules and re-anchor" mark={{ name: "rule", tone: "info" }} count={plural(detail.rules.filter(r => r.active).length, "active rule")} open={false}><RulesAndAnchor detail={detail} keeperName={keeperName} /></RecordFold>
          {finished && <CellarQuest quest={quest} />}
          <div><PageButton path="map" className="btn ghost sm" glyph="map">Open Tavern map</PageButton></div>
        </div>
      </RecordFold>
    </section>
  </div>;
}

export function ReturnedList({ room, registry, initialView = "board" }: { room: Room; registry: Registry; initialView?: "board" | "archive" }) {
  const api = useArchive();
  const navigate = useBbNavigate();
  const view = initialView;
  const setView = (next: "board" | "archive") => navigate.toPluginPanel("tavern", { subPath: next === "archive" ? "archive" : "returned", replace: true });
  const done = finishedQuests(room).filter((q) => !api.hidden.has(q.id));
  const archived = Math.max(0, room.archivedCount + api.hidden.size - api.shown.size);
  const ended = endedCounts(done);
  return <div className="tv-returned">
    <div className="tv-sline"><h1 className="tv-hero"><b className="num">{ended.returned}</b><span>returned</span></h1><div className="tv-facts">{ended.stopped > 0 && <span><b className="num">{ended.stopped}</b> stopped</span>}<span><b className="num">{archived}</b> in the cellar</span><span>each one keeps its tale and loot</span></div></div>
    <div className="tv-returned-bar"><SegFilter label="Show returned quests" value={view} onChange={setView} options={[{ id: "board", label: "On the board", count: done.length }, { id: "archive", label: vocab("cellar"), count: archived }]} /><span className="tv-sp" />{view === "board" && done.length > 1 && <button type="button" className="lnk-btn act" onClick={() => void api.archive(done)} disabled={api.pending}><PageGlyph name="archive" /><span>{CELLAR.sendAllReturned}</span></button>}</div>
    <ArchiveReceiptLine api={api} />
    <div className="tv-card tv-rows tv-wrapped">{view === "board" ? done.length ? done.map((q) => <FinishedRow key={q.id} quest={q} registry={registry} action={{ label: CELLAR.send, run: () => void api.archive([q]), disabled: api.pending }} />) : <p className="tv-empty" data-empty>No returned quests on the board{archived ? "; the rest are in the cellar" : " yet"}.</p> : <ArchivedList registry={registry} api={api} total={archived} />}</div>
  </div>;
}
