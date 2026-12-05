import { useEffect, useState } from "react";
import { age } from "../../core/marks.ts";
import { projectStanding } from "../../core/standing.ts";
import type { QuestView } from "../../core/surfaces-rpc.ts";
import { useMinute } from "../surface-clock.ts";
import { KeeperBar } from "./keeper-bar.tsx";
import { AskRows } from "./needs.tsx";
import { HeldTag, StateMark } from "./sidebar.tsx";
import { Trail } from "./trail.tsx";

type Step = QuestView["steps"][number];
function StepItem({ step }: { step: Step }) {
  return <li>
    {step.text} <span className="m">· {step.status === "done" ? "Keeper says done" : step.status}</span>
    {step.evidence.length > 0 && <ul className="tv-evidence">{step.evidence.map(({ kind, ref, detail }, i) => <li key={i}>
      {kind === "url" && /^https?:\/\//i.test(ref)
        ? <a href={ref} target="_blank" rel="noopener noreferrer">{detail || ref}</a> : <span>{detail || ref}</span>}
    </li>)}</ul>}
  </li>;
}

function Plan({ steps, plan }: Pick<QuestView, "steps" | "plan">) {
  const done = steps.filter(({ status }) => status === "verified" || status === "done");
  const open = steps.filter(step => step.status !== "verified" && step.status !== "done");
  return <section className="tv-surface-section">
    <h2>Plan</h2>
    {!steps.length && <p className="m">The Keeper has not added any steps.</p>}
    {open.length > 0 && <ul className="tv-plan-steps">{open.map(step => <StepItem key={step.id} step={step} />)}</ul>}
    {done.length > 0 && <details>
      <summary>Done steps ({done.length})</summary>
      <ul className="tv-plan-steps">{done.map(step => <StepItem key={step.id} step={step} />)}</ul>
    </details>}
    {plan.deliverables.length > 0 && <><h3>Deliverables</h3><ul className="tv-plan-steps">
      {plan.deliverables.map(({ id, text, state }) => <li key={id}>{text} · {state === "seen" ? "Seen" : "Claimed"}</li>)}
    </ul></>}
  </section>;
}

export function QuestSpace({ view, ask, unavailable }: { view: QuestView; ask?: string; unavailable: boolean }) {
  const now = useMinute();
  const { quest, oldestAt, liveness } = view.standing;
  const facts = projectStanding({ ...view.standing, now });
  const { openAsks, state } = facts;
  const byRoute = ask && view.asks.some(row => row.id === ask) ? ask : undefined;
  const [opened, setOpened] = useState(byRoute ?? view.asks[0]?.id);
  useEffect(() => { if (byRoute) setOpened(byRoute); }, [byRoute]);
  const verified = view.steps.filter(step => step.status === "verified").length;
  const claimed = view.steps.filter(step => step.status === "done").length;
  return <>
    <header className="tv-surface-heading">
      <h1>{quest.title}</h1>
      <p className="tv-quest-standing">
        <span><StateMark state={state} /> {state}{state === "Blocked" && ` · ${facts.keeperFailed ? "Keeper failed" : facts.blockedSteps ? "Blocked journal step" : "Quiet with steps open"}`}</span>
        <HeldTag {...facts} />
        <span>{openAsks} {openAsks === 1 ? "ask" : "asks"}{oldestAt !== null && ` · oldest ${age(oldestAt, now)}`}</span>
        <span>{verified} verified · {claimed} Keeper says done · {view.steps.length} steps</span>
        <span>Keeper {liveness.toLowerCase()}</span>
      </p>
    </header>
    <section className="tv-surface-section tv-quest-goal">
      <h2>Goal</h2><p data-content>{quest.mandate}</p>
      <h3>Done when</h3>
      {view.plan.doneWhen.length > 0 ? <ul data-content>{view.plan.doneWhen.map(({ id, text }) => <li key={id}>{text}</li>)}</ul>
        : <p className="m">No completion criteria yet.</p>}
    </section>
    <KeeperBar standing={view.standing} unavailable={unavailable} />
    <section className="tv-surface-section">
      <h2>Trail</h2><Trail steps={view.steps} hasAsk={openAsks > 0} />
    </section>
    <section className="tv-surface-section">
      <h2>Asks</h2>
      {!view.asks.length && <p className="m">No open asks on this quest.</p>}
      <AskRows items={view.asks.map(item => ({ kind: "ask", item }))} unavailable={unavailable}
        expanded={opened} focusAsk={byRoute} />
    </section>
    <Plan steps={view.steps} plan={view.plan} />
  </>;
}
