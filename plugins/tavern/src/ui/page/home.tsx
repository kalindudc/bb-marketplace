import { experimental_useRpcQuery, experimental_useSidebarThreads } from "@get-bb/plugin-sdk/app";
import { useRpcMutation } from "../rpc-input.ts";
import { useId, useRef, useState } from "react";
import { useArrivalRows, useCloseRows } from "../kit/live-motion.ts";
import { homeRpc } from "../../server/rpc.ts";
import { QuestCrest } from "../kit/crest.tsx";
import { EnamelIcon } from "../kit/class-icon.tsx";
import { compareStanding } from "../../core/needs.ts";
import { endingCounts, projectStanding } from "../../core/standing.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { historyDayBreak } from "../../core/since.ts";
import { surfacesRpc, type HomeView, type NeedsView, type RoomRow, type SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { decisionTime } from "../ask-card.tsx";
import { useMinute } from "../surface-clock.ts";
import { useViewValue } from "../view-state.ts";
import { KeeperBar, KeeperIdentity } from "./keeper-bar.tsx";
import { AskRows } from "./needs.tsx";
import { PauseControls } from "./pause.tsx";
import { ReadMore } from "./read-more.tsx";
import { Trail } from "./trail.tsx";
import { EndedMark, HeldTag, PageLink, QuestName, StateMark, StateWord, questPath } from "./sidebar.tsx";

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

export function ReplaceHomeKeeper({ standing, unavailable, compact = false }: {
  standing: NonNullable<HomeView["standing"]>; unavailable: boolean; compact?: boolean;
}) {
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
  </div> : <button className="btn" type="button" aria-label={compact ? "Replace Home Keeper" : undefined}
    disabled={unavailable} onClick={() => setConfirm(true)}>{compact ? "Replace" : "Replace Home Keeper"}</button>;
}

export const homeQuests = (needs?: NeedsView) => needs?.standings.filter(row => row.quest.kind !== "home") ?? [];

function StandingTable({ rows, progress, unavailable, showPlan, live = false }: {
  rows: SurfaceStanding[]; progress: ReadonlyMap<string, RoomRow>; unavailable: boolean; showPlan: boolean; live?: boolean;
}) {
  const id = useId();
  const column = (name: string) => `${id}-${name}`;
  // Explicit roles preserve the table when narrow rows stop using table layout.
  return <div className="tv-home-standings">
    <table className="tv-home-table" role="table">
      <thead role="rowgroup"><tr role="row">
        <th scope="col" role="columnheader" id={column("standing")}>Standing</th>
        <th scope="col" role="columnheader" id={column("quest")}>Quest or outpost</th>
        {showPlan && <th scope="col" role="columnheader" id={column("plan")} className="tv-home-plan">Plan</th>}
        <th scope="col" role="columnheader" id={column("keeper")}>Keeper</th>
        <th scope="col" role="columnheader" id={column("origin")} className="tv-home-origin">Started by</th>
      </tr></thead>
      <tbody role="rowgroup">{rows.map(row => {
        const { quest, keeper, label, state, paused, openAsks, closed } = row;
        return <tr key={quest.questId} role="row" data-peek-row data-motion-close-row={closed ? quest.questId : undefined}>
          <td role="cell" headers={column("standing")} className="tv-home-standing">{closed ? <EndedMark state={state} /> : <><StateMark state={state} /> <StateWord state={state} />
            {openAsks > 0 && ` · ${openAsks}`} <HeldTag state={state} paused={paused} /></>}</td>
          <th scope="row" role="rowheader" headers={column("quest")} className="tv-home-quest"><PageLink path={questPath(quest.questId)} peek={quest.questId} className="tv-crest-label"><QuestCrest {...quest} size={18}
            change={{ state: JSON.stringify([state, openAsks, row.liveness]), ready: live }} /><QuestName row={{ label, twin: row.twin, quest }} /></PageLink>
            {quest.kind === "outpost" && <span className="m"> · Outpost</span>}</th>
          {showPlan && <td role="cell" headers={column("plan")} className="tv-home-plan">{!closed && <Trail steps={progress.get(quest.questId)?.steps ?? []} hasAsk={openAsks > 0} compact live={live}
            paused={paused || closed} motionKey={quest.questId} keeperThreadId={keeper.threadId} />}</td>}
          <td role="cell" headers={column("keeper")} className="tv-home-keeper"><KeeperIdentity standing={row} unavailable={unavailable} liveness={!closed} /></td>
          <td role="cell" headers={column("origin")} className="tv-home-origin"><span className="tv-home-origin-label" aria-hidden="true">Started by: </span>
            {progress.get(quest.questId)?.startedBy ?? "Not recorded"}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function homePage(offset: number, count: number, change: (offset: number) => void) {
  const end = offset + LEDGER_PAGE_SIZE;
  return { offset, end, change, next: end < count ? end : null };
}

function useHomePage(key: string, count: number) {
  const [savedOffset, change] = useViewValue<number>(key, 0);
  const offset = Math.min(savedOffset, Math.floor(Math.max(0, count - 1) / LEDGER_PAGE_SIZE) * LEDGER_PAGE_SIZE);
  return homePage(offset, count, change);
}

function HomePageControls({ label, offset, next, change }: {
  label: string; offset: number; next: number | null; change(offset: number): void;
}) {
  if (offset === 0 && next === null) return null;
  return <nav className="tv-inline-actions" aria-label={label}>
    <button type="button" className="btn" disabled={offset === 0}
      onClick={() => change(offset - LEDGER_PAGE_SIZE)}>Previous page</button>
    <button type="button" className="btn" disabled={next === null}
      onClick={() => { if (next !== null) change(next); }}>Next page</button>
  </nav>;
}

export function HomeStandings({ quests, progress, unavailable, showPlan = !!progress, motionReady = false }: {
  quests: NeedsView["standings"]; progress?: readonly RoomRow[]; unavailable: boolean; showPlan?: boolean; motionReady?: boolean;
}) {
  const now = useMinute();
  const led = quests.map(row => ({ ...row, ...projectStanding({ ...row, now }) })).sort(compareStanding);
  const live = led.filter(row => !row.closed);
  const byQuest = new Map(progress?.map(row => [row.questId, row]));
  const closedAt = (row: SurfaceStanding) => byQuest.get(row.quest.questId)?.closedAt ?? null;
  const done = led.filter(row => row.closed).sort((a, b) => (closedAt(b) ?? 0) - (closedAt(a) ?? 0));
  const today = new Date(now).toDateString();
  const doneToday = done.filter(row => {
    const at = closedAt(row);
    return at !== null && new Date(at).toDateString() === today;
  }).length;
  const [open, setOpen] = useViewValue<boolean>("home-done", false);
  const livePage = useHomePage("home-live-page", live.length);
  const donePage = useHomePage("home-done-page", done.length);
  const table = { progress: byQuest, unavailable, showPlan };
  const onPage = live.slice(livePage.offset, livePage.end);
  const doneFold = useRef<HTMLDetailsElement>(null);
  useCloseRows(doneFold, [...onPage.map(({ quest }) => ({ id: quest.questId, closed: false })),
    ...done.filter(row => closedAt(row) !== null && !byQuest.get(row.quest.questId)?.dropped).map(({ quest }) => ({ id: quest.questId, closed: true }))], motionReady);
  return <>
    <h2>Quests {live.length > 0 && <span className="m">{live.length}</span>}</h2>
    {live.length ? <StandingTable {...table} rows={onPage} live={motionReady} />
      : <p className="m">{done.length ? "No open quests." : "No quests or outposts yet."}</p>}
    <HomePageControls label="Open work" {...livePage} />
    {done.length > 0 && <details ref={doneFold} className="tv-fold" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary data-motion-close-fold>Ended <strong>{done.length}</strong><span className="m">· {endingCounts(done)}{doneToday > 0 && ` · ${doneToday} today`}</span></summary>
      {open && <div className="tv-fold-body">
        <StandingTable {...table} rows={done.slice(donePage.offset, donePage.end)} />
        <HomePageControls label="Ended quests" {...donePage} />
      </div>}
    </details>}
  </>;
}

function HomeAsks({ view, standing, unavailable, ask, motionReady }: {
  view: HomeView; standing: NonNullable<HomeView["standing"]>; unavailable: boolean; ask?: string; motionReady: boolean;
}) {
  const focusIndex = ask ? view.asks.findIndex(item => item.id === ask) : -1;
  const [offset, change] = useViewValue<number>("home-asks-page",
    focusIndex < 0 ? 0 : Math.floor(focusIndex / LEDGER_PAGE_SIZE) * LEDGER_PAGE_SIZE, focusIndex >= 0);
  // Keep the page mounted when its final ask is answered, so the receipt stays in view.
  const page = homePage(offset, view.asks.length, change);
  return <section className="tv-surface-section tv-panel" aria-label="Asks for the home Keeper">
    <h2>Needs you from {standing.keeper.name} {view.asks.length > 0 && <span className="m">{view.asks.length}</span>}</h2>
    {offset >= view.asks.length && <p className="m">{view.asks.length ? "No open asks on this page." : "No open asks."}</p>}
    <AskRows key={page.offset} items={view.asks.slice(page.offset, page.end).map(item => ({ kind: "ask", item }))} unavailable={unavailable}
      expanded={ask} focusAsk={ask} standings={[standing]} motionReady={motionReady} />
    <HomePageControls label="Home Keeper asks" {...page} />
  </section>;
}

export function IntakeRows({ rows, intakeId, previous, live = false }: {
  rows: HomeView["intake"]; intakeId?: string; previous?: number; live?: boolean;
}) {
  const root = useRef<HTMLUListElement>(null);
  useArrivalRows("intake", root, rows, live && !intakeId);
  if (!rows.length) return null;
  return <ul ref={root} className="tv-records">{rows.map(({ id, at, text, outcome, questId, reason, link, replyState }, index) => {
    const day = historyDayBreak(index > 0 ? rows[index - 1].at : previous, at);
    return <li key={id} data-motion-row={id} className={id === intakeId ? "tv-highlight" : undefined}>
      {day && <span className="tv-record-day">{day}</span>}
      <span className="tv-record-meta"><strong>{outcome}</strong><time dateTime={new Date(at).toISOString()}>{decisionTime(at)}</time></span>
      <div className="tv-intake-text"><ReadMore viewKey={`intake-text:${id}`} label="the intake message" text={text} /></div>
      {reason && <ReadMore viewKey={`intake-note:${id}`} label="the Home Keeper’s note" text={reason} />}
      <span className="tv-record-actions">
        {replyState && <span className="m">{replyState === "failed" ? "Check Slack reply" : "Slack reply pending"}</span>}
        {questId && <PageLink path={questPath(questId)}>Open quest</PageLink>}
        {link && /^https?:\/\//i.test(link) && <a href={link} target="_blank" rel="noopener noreferrer">Open source</a>}
      </span>
    </li>;
  })}</ul>;
}

function EarlierIntake({ count, previous }: { count: number; previous?: number }) {
  const page = useHomePage("intake-earlier-page", count);
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "home.intake", input: { offset: page.offset } });
  return <div className="tv-fold-body">
    {error ? <p role="alert">{error.message} <button type="button" className="btn" onClick={refetch}>Retry</button></p>
      : !data ? <p role="status">Loading earlier intake…</p> : <>
        <IntakeRows rows={data.rows} previous={page.offset === 0 ? previous : undefined} />
        <HomePageControls label="Earlier intake" {...page} next={data.next} />
      </>}
  </div>;
}

export function HomeIntake({ view, intakeId, live = false }: { view: HomeView; intakeId?: string; live?: boolean }) {
  const [open, setOpen] = useViewValue<boolean>("intake-earlier", false);
  const earlier = view.intakeCount - view.intake.length;
  return <section className="tv-surface-section tv-top tv-intake tv-panel" aria-label="Intake">
    <h2 id="tv-home-intake" tabIndex={-1} ref={intakeId ? node => node?.focus() : undefined}>Intake</h2>
    {!view.intake.length && (intakeId ? <p className="m">This intake item is no longer available.</p>
      : <div className="tv-page-stack">
        <p className="tv-identity"><EnamelIcon icon="raven" size={18} /><strong>No goals or ravens yet.</strong></p>
        {view.standing && <p className="m"><PageLink path="home/goal">Message {view.standing.keeper.name}</PageLink>
          {view.ravensEnabled ? ", or send a raven from Slack." : " with a goal or a link."}</p>}
      </div>)}
    <IntakeRows rows={view.intake} intakeId={intakeId} live={live} />
    {intakeId ? <PageLink path="home">Show all intake</PageLink>
      : earlier > 0 && <details className="tv-fold" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
        <summary>{earlier} earlier</summary>
        {open && <EarlierIntake count={earlier} previous={view.intake.at(-1)?.at} />}
      </details>}
  </section>;
}

function WeekInReview({ now }: { now: number }) {
  const week = new Date(now);
  week.setHours(0, 0, 0, 0);
  week.setDate(week.getDate() - (week.getDay() + 6) % 7);
  const start = week.valueOf();
  const end = week.setDate(week.getDate() + 7);
  const tally = experimental_useRpcQuery({ contract: surfacesRpc, method: "room.tally", input: { start, end } });
  return tally.data && !tally.error ? <p className="m tv-home-insights"><PageLink path="insights">
    This week: {tally.data.closed} completed, {tally.data.answered} {tally.data.answered === 1 ? "ask" : "asks"} answered
  </PageLink></p> : null;
}

export function HomeSpace({ view, needs, progress, unavailable, ask, goal, intakeId, start, motionReady = false, standingsReady = false }: {
  view: HomeView; needs?: NeedsView; progress?: readonly RoomRow[]; unavailable: boolean; ask?: string; goal?: boolean; intakeId?: string; start?: boolean;
  motionReady?: boolean; standingsReady?: boolean;
}) {
  const now = useMinute();
  const { standing } = view;
  if (!standing) return <>
    <h1 className="sr">Home Keeper</h1><StartHome unavailable={unavailable} />
    {(view.intakeCount > 0 || intakeId) && <HomeIntake view={view} intakeId={intakeId} live={motionReady} />}
  </>;
  const { keeper } = standing;
  const quests = homeQuests(needs);
  return <>
    <h1 className="sr">Home Keeper</h1>
    {start && standing.keeperFailed && <StartHome unavailable={unavailable} />}
    <section className="tv-surface-section tv-panel" aria-labelledby="tv-home-goal">
      <KeeperBar standing={standing} unavailable={unavailable} now={now} focusMessage={goal}
        homeHeading={<h2 id="tv-home-goal">Tell {keeper.name} a goal, a priority, or a link</h2>}
        homeActions={<>
          {!standing.closed && <PauseControls key={standing.quest.questId} questId={standing.quest.questId} unavailable={unavailable} />}
          <ReplaceHomeKeeper key={keeper.threadId} standing={standing} unavailable={unavailable} />
        </>} />
      {(standing.paused || standing.state === "Keeper archived") && <p><StateMark {...standing} /> <StateWord {...standing} /> <HeldTag {...standing} /></p>}
    </section>
    <div className="tv-room-grid">
      <div className="tv-page-stack">
        <section className="tv-surface-section tv-panel" aria-label="Quests">
          <HomeStandings quests={quests} progress={progress} unavailable={unavailable} motionReady={standingsReady && !!needs} />
        </section>
        <HomeAsks view={view} standing={standing} unavailable={unavailable} ask={ask} motionReady={motionReady} />
      </div>
      <HomeIntake view={view} intakeId={intakeId} live={motionReady} />
    </div>
    <WeekInReview now={now} />
  </>;
}
