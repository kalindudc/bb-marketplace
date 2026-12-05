import { experimental_useSidebarThreads, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useRpcMutation } from "../rpc-input.ts";
import { useId, useState } from "react";
import { homeRpc } from "../../server/rpc.ts";
import { compareStanding } from "../../core/needs.ts";
import { projectStanding } from "../../core/standing.ts";
import type { HomeView, NeedsView, RoomRow } from "../../core/surfaces-rpc.ts";
import { decisionTime } from "../ask-card.tsx";
import { useMinute } from "../surface-clock.ts";
import { KeeperBar } from "./keeper-bar.tsx";
import { AskRows } from "./needs.tsx";
import { PauseControls } from "./pause.tsx";
import { Trail } from "./trail.tsx";
import { HeldTag, PageLink, StateMark, StateWord, questPath } from "./sidebar.tsx";

function StartHome({ unavailable }: { unavailable: boolean }) {
  const { projects, status } = experimental_useSidebarThreads();
  const [projectId, setProjectId] = useState("");
  const project = useId();
  const mutation = useRpcMutation({ contract: homeRpc, method: "home.start" });
  return <section className="tv-home-card tv-surface-section">
    <h2>Start the home Keeper</h2>
    <p>Choose the project that will host the Keeper for new goals and ravens.</p>
    <label htmlFor={project}>Project</label>
    <select id={project} value={projectId} onChange={event => setProjectId(event.target.value)}>
      <option value="" disabled>Choose a project</option>
      {projects.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
    </select>
    {status === "error" && <p role="alert">Could not load projects.</p>}
    {status === "ready" && !projects.length && <p>No projects are available.</p>}
    <div className="tv-inline-actions"><button type="button" className="btn pri"
      disabled={unavailable || !projects.some(({ id }) => id === projectId) || mutation.isPending}
      onClick={() => void mutation.mutate({ projectId }).catch(() => {})}>
      {mutation.isPending ? "Starting…" : "Start home Keeper"}
    </button></div>
    {mutation.error && <p role="alert">{mutation.error.message}</p>}
  </section>;
}

export function ReplaceHomeKeeper({ standing, unavailable }: { standing: NonNullable<HomeView["standing"]>; unavailable: boolean }) {
  const mutation = useRpcMutation({ contract: homeRpc, method: "home.replace" });
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState("");
  return confirm ? <div className="tv-page-stack tv-home-replace-confirm" role="group" aria-label="Confirm replacing the home Keeper">
    <p>Tavern archives {standing.keeper.name} after starting a new Keeper with a fresh name. The new Keeper reads the home notes and open work. Ravens and quests stay in place.</p>
    {problem && <p role="alert">{problem}</p>}
    <div className="tv-inline-actions">
      <button type="button" className="btn" disabled={mutation.isPending} onClick={() => { setConfirm(false); setProblem(""); }}>Cancel</button>
      <button type="button" className="btn pri" disabled={unavailable || mutation.isPending}
        onClick={() => {
          setProblem("");
          void mutation.mutate({ revision: standing.keeper.revision }).then(() => setConfirm(false), error =>
            setProblem(error instanceof Error ? error.message : String(error)));
        }}>{mutation.isPending ? "Replacing…" : "Replace Keeper"}</button>
    </div>
  </div> : <button className="btn" type="button" disabled={unavailable} onClick={() => setConfirm(true)}>Replace Home Keeper</button>;
}

export const homeQuests = (needs?: NeedsView) => needs?.standings.filter(row => row.quest.kind !== "home") ?? [];

export function HomeStandings({ quests, progress, unavailable }: {
  quests: NeedsView["standings"]; progress?: readonly RoomRow[]; unavailable: boolean;
}) {
  const now = useMinute();
  const navigate = useBbNavigate();
  const led = quests.map(row => ({ ...row, ...projectStanding({ ...row, now }) })).sort(compareStanding);
  const steps = new Map(progress?.map(row => [row.questId, row.steps]));
  return led.length ? <table className="tv-home-table">
    <thead><tr><th scope="col">Standing</th><th scope="col">Quest or outpost</th>{progress && <th className="tv-home-plan" scope="col">Plan</th>}<th scope="col">Keeper</th></tr></thead>
    <tbody>{led.map(({ quest, keeper, liveness, state, paused, openAsks }) => <tr key={quest.questId}>
      <td className="tv-home-standing"><StateMark state={state} /> <StateWord state={state} />{openAsks > 0 && ` · ${openAsks}`} <HeldTag state={state} paused={paused} /></td>
      <th scope="row"><PageLink path={questPath(quest.questId)}>{quest.name}</PageLink>
        {quest.kind === "outpost" && <span className="m"> · Outpost</span>}</th>
      {progress && <td className="tv-home-plan"><Trail steps={steps.get(quest.questId) ?? []} hasAsk={openAsks > 0} compact /></td>}
      <td><button type="button" className="btn tv-home-keeper" disabled={unavailable} onClick={() => navigate.toThread(keeper.threadId)}
        aria-label={`Open ${keeper.name}’s thread for ${quest.name}`}>{keeper.name} · {liveness}</button></td>
    </tr>)}</tbody>
  </table> : <p className="m">No led work yet.</p>;
}

export function HomeSpace({ view, needs, progress = [], unavailable, ask, goal, intakeId, start, previous, next }: {
  view: HomeView; needs?: NeedsView; progress?: readonly RoomRow[]; unavailable: boolean; ask?: string; goal?: boolean; intakeId?: string; start?: boolean;
  previous?: () => void; next?: () => void;
}) {
  const now = useMinute();
  const { standing } = view;
  if (!standing) return <><h1 className="sr">Home Keeper</h1><StartHome unavailable={unavailable} /></>;
  const { keeper } = standing;
  const quests = homeQuests(needs);
  return <>
    <h1 className="sr">Home Keeper</h1>
    {start && standing.keeperFailed && <StartHome unavailable={unavailable} />}
    <section className="tv-surface-section" aria-labelledby="tv-home-goal">
      <h2 id="tv-home-goal">Tell {keeper.name} a goal, a priority, or a link</h2>
      <KeeperBar standing={standing} unavailable={unavailable} now={now} focusMessage={goal}
        homeActions={<div className="tv-inline-actions tv-home-toolbar">
          {!standing.closed && <PauseControls key={standing.quest.questId} questId={standing.quest.questId} unavailable={unavailable} />}
          <ReplaceHomeKeeper key={keeper.threadId} standing={standing} unavailable={unavailable} />
        </div>} />
      {(standing.paused || standing.state === "Keeper archived") && <p><StateMark {...standing} /> <StateWord {...standing} /> <HeldTag {...standing} /></p>}
    </section>
    <div className="tv-room-grid">
      <div className="tv-page-stack">
        <section className="tv-surface-section" aria-label="Work led by the home Keeper">
          <h2>Led by {keeper.name} <span className="m">{quests.length}</span></h2>
          <HomeStandings quests={quests} progress={progress} unavailable={unavailable} />
        </section>
        <section className="tv-surface-section" aria-label="Asks for the home Keeper">
          <h2>Needs you from {keeper.name} <span className="m">{view.asks.length}</span></h2>
          {!view.asks.length && <p className="m">No open asks.</p>}
          <AskRows items={view.asks.map(item => ({ kind: "ask", item }))} unavailable={unavailable}
            expanded={ask} focusAsk={ask} standings={[standing]} />
        </section>
      </div>
      <section className="tv-surface-section tv-top" aria-label="Intake">
        <h2 id="tv-home-intake" tabIndex={-1} ref={intakeId ? node => node?.focus() : undefined}>Intake</h2>
        {!view.intake.length && <p className="m">No goals or ravens yet.</p>}
        <ul className="tv-records">{view.intake.map(({ id, at, text, outcome, questId, reason, link }) =>
          <li key={id} className={id === intakeId ? "tv-highlight" : undefined}>
            <span className="tv-record-meta"><strong>{outcome}</strong><time dateTime={new Date(at).toISOString()}>{decisionTime(at)}</time></span>
            <span data-content>{text}</span>
            {reason && <span className="m">{reason}</span>}
            <span className="tv-record-actions">
              {questId && <PageLink path={questPath(questId)}>Open quest</PageLink>}
              {link && /^https?:\/\//i.test(link) && <a href={link} target="_blank" rel="noopener noreferrer">Open source</a>}
            </span>
          </li>)}</ul>
        <div className="tv-inline-actions">
          {previous && <button type="button" className="btn" onClick={previous}>Newer intake</button>}
          {next && <button type="button" className="btn" onClick={next}>Earlier intake</button>}
        </div>
      </section>
    </div>
  </>;
}
