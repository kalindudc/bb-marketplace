import { useEffect, useId, useRef, useState } from "react";
import { age, STATE_MARK } from "../../core/marks.ts";
import { projectStanding } from "../../core/standing.ts";
import type { QuestView } from "../../core/surfaces-rpc.ts";
import { useViewValue } from "../view-state.ts";
import { useMinute } from "../surface-clock.ts";
import { KeeperBar } from "./keeper-bar.tsx";
import { AskRows } from "./needs.tsx";
import { PauseControls } from "./pause.tsx";
import { QuestMenu } from "./quest-menu.tsx";
import { QuestPane } from "./quest-pane.tsx";
import { Since } from "./since.tsx";
import { blockedReason, HeldTag, StateMark, StateWord } from "./sidebar.tsx";
import { heldStepNumber, Trail, TrailCaption } from "./trail.tsx";

type Step = QuestView["steps"][number];
function StepItem({ step, work = [] }: { step: Step; work?: { id: string; state: string }[] }) {
  return <li>
    {step.text} <span className="m">· {step.status === "done" ? "Keeper says done" : step.status}</span>
    {work.length > 0 && <ul className="tv-evidence">{work.map(item => <li key={item.id}>{item.id}: {item.state}</li>)}</ul>}
    {step.evidence.length > 0 && <ul className="tv-evidence">{step.evidence.map(({ kind, ref, detail }, i) => <li key={i}>
      {kind === "url" && /^https?:\/\//i.test(ref)
        ? <a href={ref} target="_blank" rel="noopener noreferrer">{detail || ref}</a> : <span>{detail || ref}</span>}
    </li>)}</ul>}
  </li>;
}

export function QuestProgress({ steps, plan, progress }: Pick<QuestView, "steps" | "plan" | "progress">) {
  const done = steps.filter(({ status }) => status === "verified" || status === "done");
  const open = steps.filter(step => step.status !== "verified" && step.status !== "done");
  const [doneOpen, setDoneOpen] = useViewValue<boolean>("done-steps", false);
  const [workersOpen, setWorkersOpen] = useViewValue<boolean>("worker-journals", false);
  const workByStep = new Map(progress?.steps.map(({ id, work }) => [id, work]));
  return <>
    {!steps.length && !plan.deliverables.length && !progress?.workers.length && <p className="m">No plan steps or deliverables yet.</p>}
    {open.length > 0 && <ul className="tv-plan-steps">{open.map(step => <StepItem key={step.id} step={step}
      work={workByStep.get(step.id)} />)}</ul>}
    {done.length > 0 && <details open={doneOpen} onToggle={event => setDoneOpen(event.currentTarget.open)}>
      <summary>Done steps ({done.length})</summary>
      <ul className="tv-plan-steps">{done.map(step => <StepItem key={step.id} step={step}
        work={workByStep.get(step.id)} />)}</ul>
    </details>}
    {!!progress?.workers.length && <details open={workersOpen} onToggle={event => setWorkersOpen(event.currentTarget.open)}>
      <summary>Worker journals ({progress.workers.length})</summary>
      <ul className="tv-plan-steps">{progress.workers.map(worker => <li key={worker.threadId}>
        {worker.name}: {worker.done} of {worker.total} done, {worker.doing} doing, {worker.blocked} blocked
        {worker.current && <> · {worker.current.text}</>}
      </li>)}</ul>
    </details>}
    {plan.deliverables.length > 0 && <><h3>Deliverables</h3><ul className="tv-plan-steps">
      {plan.deliverables.map(({ id, text, state }) => <li key={id}>{text} · {state === "seen" ? "Seen" : "Claimed"}</li>)}
    </ul></>}
  </>;
}

export function DoneWhen({ plan, progress }: Pick<QuestView, "plan" | "progress">) {
  if (!plan.doneWhen.length) return <span className="m">No completion criteria yet.</span>;
  const evidence = new Map(progress?.doneWhen.map(({ id, backing }) => [id, backing]));
  return <ul data-content>{plan.doneWhen.map(({ id, text }) => {
    const backing = evidence.get(id);
    const url = backing?.kind === "work" && backing.url && /^https?:\/\//i.test(backing.url) ? backing.url : null;
    return <li key={id}>{text} <span className="m">· {backing?.kind === "verdict"
      ? <>Verified verdict at <code title={backing.commit}>{backing.commit.slice(0, 7)}</code></>
      : backing?.kind === "work" ? url
        ? <a href={url} target="_blank" rel="noreferrer">{backing.id} {backing.state}</a>
        : `${backing.id} ${backing.state}` : "Not met"}</span></li>;
  })}</ul>;
}

/** The goal under the quest's name: two lines, with "more" when it runs longer. */
export function QuestGoal({ text }: { text: string }) {
  const [open, setOpen] = useViewValue<boolean>("goal", false);
  const [clamped, setClamped] = useState(false);
  const goal = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useEffect(() => {
    const node = goal.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setClamped(node.scrollHeight > node.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);
  return <div className="tv-goal">
    <p ref={goal} id={id} className={open ? "tv-goal-text" : "tv-goal-text tv-goal-clamped"} data-content>{text}</p>
    {(clamped || open) && <button type="button" className="lnk tv-goal-more" aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(!open)}>{open ? "less" : "more"}</button>}
  </div>;
}

export function QuestSpace({ view, ask, unavailable, ledger, ledgerQuery, action }: {
  view: QuestView; ask?: string; unavailable: boolean; ledger?: boolean; ledgerQuery?: string; action?: "Replace Keeper" | "Drop";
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
  const asks = <section className="tv-surface-section">
    <h2 className="tv-col-head">Asks</h2>
    {!view.asks.length && <p className="m">No open asks.</p>}
    <AskRows items={view.asks.map(item => ({ kind: "ask", item }))} unavailable={unavailable}
      expanded={opened} focusAsk={byRoute} standings={[view.standing]}
      stepByQuest={new Map([[quest.questId, heldStepNumber(view.steps)]])} />
  </section>;
  if (quest.kind === "home") return <>
    <h1 className="sr">Home Keeper</h1>
    {keeper}
    {asks}
  </>;
  return <>
    <header className="tv-surface-heading tv-quest-goal">
      <div className="tv-quest-topline">
      <p className="tv-quest-standing">
        <span className={`tv-state-${STATE_MARK[state].color}`}><StateMark state={state} /> <StateWord state={state} />
          {state === "Blocked" && ` · ${blockedReason(facts)}`}
        </span>
        {facts.paused && state !== "Paused" && state !== "Done" && <span><HeldTag {...facts} /></span>}
        <span>{openAsks} {openAsks === 1 ? "ask" : "asks"}{oldestAt !== null && ` · oldest ${age(oldestAt, now, true)}`}</span>
        {view.steps.length ? <TrailCaption verified={verified} claimed={claimed} total={view.steps.length} /> : <span>No steps yet</span>}
        {view.prsNeedKeeper > 0 && <span className="tv-state-attention">{view.prsNeedKeeper} {view.prsNeedKeeper === 1 ? "PR needs" : "PRs need"} the Keeper</span>}
        <span>{view.spend.line}</span>
      </p>
      <div className="tv-quest-tools">
        {!facts.closed && <PauseControls questId={quest.questId} unavailable={unavailable} />}
        <QuestMenu key={action ?? "default"} view={view} unavailable={unavailable} initialAction={action} />
      </div>
      </div>
      <h1 title={quest.title}>{quest.name}</h1>
      {quest.kind === "outpost" ? <p className="tv-goal-text">Standing outpost</p> : <QuestGoal text={quest.mandate} />}
      {quest.kind === "quest" && <div className="tv-done-when">
        <strong>Done when</strong>
        <DoneWhen {...view} />
      </div>}
    </header>
    {keeper}
    {view.steps.length > 0 && <section className="tv-surface-section">
      <h2>Trail</h2><Trail steps={view.steps} hasAsk={openAsks > 0} />
    </section>}
    <a className="btn ghost tv-jump-details" href="#tv-quest-details">Quest details</a>
    <div className="tv-quest-grid">
      <div className="tv-page-stack">
        {asks}
        {(view.steps.length > 0 || view.plan.deliverables.length > 0 || !!view.progress?.workers.length) &&
          <section className="tv-surface-section"><h2>Progress</h2><QuestProgress {...view} /></section>}
        <Since questId={quest.questId} />
      </div>
      <QuestPane key={`${quest.questId}:${!!ledger}:${ledgerQuery ?? ""}`} questId={quest.questId} plan={view.plan} ledger={ledger} ledgerQuery={ledgerQuery}
        workCounts={view.workCounts} keeperThreadId={view.standing.keeper.threadId} outpost={view.outpost} />
    </div>
  </>;
}
