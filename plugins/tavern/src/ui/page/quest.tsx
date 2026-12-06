import { useState } from "react";
import { age, STATE_MARK } from "../../core/marks.ts";
import { plainWords } from "../../core/plain-words.ts";
import { projectStanding } from "../../core/standing.ts";
import type { QuestView } from "../../core/surfaces-rpc.ts";
import { QuestCrest } from "../kit/crest.tsx";
import { useViewValue } from "../view-state.ts";
import { useMinute } from "../surface-clock.ts";
import { KeeperBar } from "./keeper-bar.tsx";
import { AskRows } from "./needs.tsx";
import { PauseControls } from "./pause.tsx";
import { QuestMenu } from "./quest-menu.tsx";
import { QuestPane } from "./quest-pane.tsx";
import { KeeperChange, QuestDecisions, QuestOutcome } from "./quest-record.tsx";
import { ReadMore } from "./read-more.tsx";
import { QuestHistory, Since } from "./since.tsx";
import { blockedReason, HeldTag, StateMark, StateWord } from "./sidebar.tsx";
import { heldStepNumber, Trail, TrailCaption } from "./trail.tsx";

type Step = QuestView["steps"][number];
const stepWords = { todo: "To do", doing: "In progress", done: "Keeper says done", blocked: "Blocked",
  verified: "Verified", rejected: "Needs another pass" } satisfies Record<Step["status"], string>;

function StepItem({ step, work = [], plain = false }: { step: Step; work?: { id: string; state: string }[]; plain?: boolean }) {
  return <li>
    <span data-content>{plain ? plainWords(step.text) : step.text}</span> <span className="m">· {stepWords[step.status]}</span>
    {work.length > 0 && <ul className="tv-evidence">{work.map(item => <li key={item.id}>
      {plain ? "Linked work" : item.id}: {item.state.replaceAll("-", " ")}</li>)}</ul>}
    {step.evidence.length > 0 && <ul className="tv-evidence">{step.evidence.map(({ kind, ref, detail }, i) => <li key={i}>
      {kind === "url" && /^https?:\/\//i.test(ref)
        ? <a href={ref} target="_blank" rel="noopener noreferrer">{plain ? plainWords(detail ?? "") || "Open evidence" : detail || ref}</a>
        : <span>{plain ? plainWords(detail || ref) : detail || ref}</span>}
    </li>)}</ul>}
  </li>;
}

export function QuestProgress({ steps, plan, progress, plain }: Pick<QuestView, "steps" | "plan" | "progress"> & { plain?: boolean }) {
  const done = steps.filter(({ status }) => status === "verified" || status === "done");
  const open = steps.filter(step => step.status !== "verified" && step.status !== "done");
  const [doneOpen, setDoneOpen] = useViewValue<boolean>("done-steps", false);
  const [workersOpen, setWorkersOpen] = useViewValue<boolean>("worker-journals", false);
  const workByStep = new Map(progress?.steps.map(({ id, work }) => [id, work]));
  return <>
    {!steps.length && !plan.deliverables.length && !progress?.workers.length && <p className="m">No plan steps or deliverables yet.</p>}
    {open.length > 0 && <ul className="tv-plan-steps">{open.map(step => <StepItem key={step.id} step={step}
      work={workByStep.get(step.id)} plain={plain} />)}</ul>}
    {done.length > 0 && <details open={doneOpen} onToggle={event => setDoneOpen(event.currentTarget.open)}>
      <summary>Done steps ({done.length})</summary>
      <ul className="tv-plan-steps">{done.map(step => <StepItem key={step.id} step={step}
        work={workByStep.get(step.id)} plain={plain} />)}</ul>
    </details>}
    {!!progress?.workers.length && <details open={workersOpen} onToggle={event => setWorkersOpen(event.currentTarget.open)}>
      <summary>Worker journals ({progress.workers.length})</summary>
      <ul className="tv-plan-steps">{progress.workers.map(worker => <li key={worker.threadId}>
        {worker.name}: {worker.done} of {worker.total} done, {worker.doing} in progress, {worker.blocked} blocked
        {worker.current && <> · {plain ? plainWords(worker.current.text) : worker.current.text}</>}
      </li>)}</ul>
    </details>}
    {plan.deliverables.length > 0 && <><h3>Deliverables</h3><ul className="tv-plan-steps">
      {plan.deliverables.map(({ id, text, state }) => <li key={id}>{plain ? plainWords(text) : text} · {state === "seen" ? "Seen" : "Claimed"}</li>)}
    </ul></>}
  </>;
}

export function QuestSpace({ view, ask, unavailable, ledger, ledgerAnchor, action, motionReady = false }: {
  view: QuestView; ask?: string; unavailable: boolean; motionReady?: boolean; ledger?: boolean; ledgerAnchor?: string; action?: "Replace Keeper" | "Drop";
}) {
  const now = useMinute();
  const { quest, oldestAt } = view.standing;
  const facts = projectStanding({ ...view.standing, now });
  const { openAsks, state } = facts;
  const byRoute = ask && view.asks.some(row => row.id === ask) ? ask : undefined;
  const [defaultAsk] = useState(view.asks[0]?.id);
  const opened = byRoute ?? defaultAsk;
  const verified = view.steps.filter(step => step.status === "verified").length;
  const claimed = view.steps.filter(step => step.status === "done").length;
  const keeper = <KeeperBar standing={view.standing} unavailable={unavailable} now={now} />;
  // An ended quest has no open asks: its panel holds only past decisions, and hides when there are none.
  const asks = <section className={`tv-surface-section tv-panel${facts.closed ? " tv-decisions-panel" : ""}`}>
    {!facts.closed && <h2 className="tv-col-head">Asks</h2>}
    {!view.asks.length && !facts.closed && <p className="m">No open asks.</p>}
    <AskRows items={view.asks.map(item => ({ kind: "ask", item }))} unavailable={unavailable}
      expanded={opened} focusAsk={byRoute} standings={[view.standing]} motionReady={motionReady}
      stepByQuest={new Map([[quest.questId, heldStepNumber(view.steps)]])} />
    {quest.kind !== "home" && <QuestDecisions questId={quest.questId} />}
  </section>;
  if (quest.kind === "home") return <>
    <h1 className="sr">Home Keeper</h1>
    {keeper}
    {asks}
  </>;
  return <>
    <section className="tv-panel tv-quest-story" aria-label="Quest">
    <header className="tv-surface-heading tv-quest-goal">
      <QuestMenu key={action ?? "default"} view={view} unavailable={unavailable} initialAction={action}
        title={<h1 className="tv-crest-label"><QuestCrest {...quest} size={40}
          change={{ state: JSON.stringify([state, view.asks.map(ask => ask.id), verified]), ready: motionReady }} /><span>{view.standing.label ?? quest.name}</span></h1>}
        controls={!facts.closed && <PauseControls questId={quest.questId} unavailable={unavailable} />} />
      {quest.kind === "outpost" && <p className="m">Standing outpost</p>}
      <ReadMore text={quest.mandate} viewKey="goal" source />
      {facts.closed ? view.spend.usd !== null && <p className="tv-quest-standing"><span>{view.spend.line}</span></p> : <p className="tv-quest-standing">
        <span className={`tv-state-${STATE_MARK[state].color}`}><StateMark state={state} /> <StateWord state={state} />
          {state === "Blocked" && ` · ${blockedReason(facts)}`}
        </span>
        {facts.paused && state !== "Paused" && !facts.closed && <span><HeldTag {...facts} /></span>}
        <span>{openAsks} {openAsks === 1 ? "ask" : "asks"}{oldestAt !== null && ` · oldest ${age(oldestAt, now, true)}`}</span>
        {view.steps.length ? <TrailCaption verified={verified} claimed={claimed} total={view.steps.length} /> : !facts.closed && <span>No steps yet</span>}
        {view.prsNeedKeeper > 0 && <span className="tv-state-attention">{view.prsNeedKeeper} {view.prsNeedKeeper === 1 ? "PR needs" : "PRs need"} the Keeper</span>}
        <span>{view.spend.line}</span>
      </p>}
      <KeeperChange change={view.takeover} now={now} />
    </header>
    <QuestOutcome view={view} live={motionReady} />
    {keeper}
    </section>
    {view.steps.length > 0 && <section className="tv-surface-section tv-panel">
      <h2>Trail</h2><Trail steps={view.steps} hasAsk={openAsks > 0} live={motionReady}
        motionKey={quest.questId} keeperThreadId={view.standing.keeper.threadId} paused={facts.paused || facts.closed} />
    </section>}
    <a className="btn ghost tv-jump-details" href="#tv-quest-details">Quest details</a>
    <div className="tv-quest-grid">
      <div className="tv-page-stack">
        {asks}
        {(view.steps.length > 0 || view.plan.deliverables.length > 0 || !!view.progress?.workers.length) &&
          <section className="tv-surface-section tv-panel"><h2>Progress</h2><QuestProgress {...view} /></section>}
        <Since questId={quest.questId} />
        <QuestHistory questId={quest.questId} />
      </div>
      <QuestPane key={`${quest.questId}:${!!ledger}:${ledgerAnchor ?? ""}`} questId={quest.questId} plan={view.plan} ledger={ledger} ledgerAnchor={ledgerAnchor}
        closed={facts.closed} workCounts={view.workCounts} keeperThreadId={view.standing.keeper.threadId} outpost={view.outpost} />
    </div>
  </>;
}
