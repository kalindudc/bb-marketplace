import { age } from "../../core/marks.ts";
import { compareStanding } from "../../core/needs.ts";
import { endingCounts } from "../../core/standing.ts";
import type { NeedsView, RoomRow, SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { QuestCrest } from "../kit/crest.tsx";
import { StatusLine } from "../status-line.tsx";
import { useMinute } from "../surface-clock.ts";
import { ReplaceHomeKeeper } from "./home.tsx";
import { NeedsPage } from "./needs.tsx";
import { EndedMark, HeldTag, PageLink, QuestName, StateMark, StateWord, questPath } from "./sidebar.tsx";
import { KeeperIdentity, Liveness } from "./keeper-bar.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { STATE_MARK } from "../../core/marks.ts";
import { useViewValue } from "../view-state.ts";
import { Since } from "./since.tsx";
import { heldStepNumber, Trail, TrailCaption, trailParts } from "./trail.tsx";

const endedOn = (at: number | null | undefined) => at == null ? "" : new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });

export function QuestRows({ rows, progress, unavailable, motionReady = false }: {
  rows: readonly SurfaceStanding[]; progress: ReadonlyMap<string, RoomRow>; unavailable: boolean; motionReady?: boolean;
}) {
  return <ul className="tv-room-rows">{rows.map(row => {
    const { keeper, quest, openAsks, state } = row;
    const { steps = [], closedAt } = progress.get(quest.questId) ?? {};
    const { verified, claimed } = trailParts(steps, false).counts;
    const name = <PageLink path={questPath(quest.questId)} peek={quest.questId} className="tv-room-name tv-crest-label"><QuestCrest {...quest} size={16}
      change={{ state: JSON.stringify([state, openAsks, row.oldestAt, verified]), ready: motionReady }} /><QuestName row={row} className="tv-room-title" /></PageLink>;
    // An ended row is a record: its mark, its name, when it ended and who kept it. No trail, no state word, no liveness.
    if (row.closed) return <li key={quest.questId} data-peek-row className="tv-room-row tv-room-ended">
      <EndedMark {...row} />
      <div className="tv-room-item">{name}</div>
      <span className="tv-room-progress">{endedOn(closedAt)}</span>
      <KeeperIdentity standing={row} unavailable={unavailable} className="tv-room-keeper" liveness={false} />
    </li>;
    return <li key={quest.questId} data-peek-row className={`tv-room-row${row.update && state !== "Keeper archived" ? " tv-room-with-status" : ""}`}>
      <StateMark state={state} />
      <div className="tv-room-item">
        {name}
        <span className="tv-room-status"><span><StateWord {...row} /> <HeldTag {...row} />
          {openAsks > 0 && ` · ${openAsks} ${openAsks === 1 ? "ask" : "asks"}`}
        </span><StatusLine update={row.update} inline /></span>
      </div>
      <div className="tv-room-progress">
        <Trail steps={steps} hasAsk={openAsks > 0} compact live={motionReady}
          motionKey={quest.questId} keeperThreadId={keeper.threadId} paused={row.paused || row.closed} />
        {steps.length > 0 ? <TrailCaption verified={verified} claimed={claimed} total={steps.length} compact /> : <span>No steps yet</span>}
      </div>
      {state === "Keeper archived" && quest.kind === "quest" ? <div className="tv-room-keeper tv-inline-actions tv-archived-actions">
        <PageLink className="btn" path={`${questPath(quest.questId)}/replace`}>Start a new Keeper</PageLink>
        <PageLink className="btn" path={`${questPath(quest.questId)}/drop`}>Drop quest</PageLink>
      </div> : <KeeperIdentity standing={row} unavailable={unavailable} className="tv-room-keeper" />}
    </li>;
  })}</ul>;
}

export function Room({ view, progress, unavailable, ask, archive, tally, motionReady = false, progressReady = false }: {
  view: NeedsView; progress: readonly RoomRow[]; unavailable: boolean; ask?: string; archive?: boolean;
  tally?: { closed: number; answered: number }; motionReady?: boolean; progressReady?: boolean;
}) {
  const now = useMinute();
  const standings = [...view.standings].sort(compareStanding);
  const home = standings.find(row => row.quest.kind === "home");
  const quests = standings.filter(row => row.quest.kind === "quest");
  const open = quests.filter(row => !row.closed);
  const outposts = standings.filter(row => row.quest.kind === "outpost" && !row.closed);
  const done = standings.filter(row => row.closed && row.quest.kind !== "home");
  const byQuest = new Map(progress.map(row => [row.questId, row]));
  const steps = new Map(progress.map(row => [row.questId, heldStepNumber(row.steps)]));
  const today = new Date(now).toDateString();
  const doneToday = done.filter(row => {
    const at = byQuest.get(row.quest.questId)?.closedAt;
    return at != null && new Date(at).toDateString() === today;
  });
  const [doneOpen, setDoneOpen] = useViewValue<boolean>("done-today", false);
  const [earlierOpen, setEarlierOpen] = useViewValue<boolean>("done-earlier", false);
  const recentFirst = [...done].sort((a, b) => (byQuest.get(b.quest.questId)?.closedAt ?? 0) - (byQuest.get(a.quest.questId)?.closedAt ?? 0));
  if (archive) return <section className="tv-surface-section tv-panel">
    <div className="tv-title-row"><h1>Ended quests</h1>{done.length > 0 && <span className="m">{endingCounts(done)}</span>}</div>
    {done.length ? <QuestRows rows={recentFirst} progress={byQuest} unavailable={unavailable} /> : <p className="m">No closed quests yet.</p>}
  </section>;
  const oldest = view.queue[0]?.item.createdAt;
  const tallies = ["Blocked", "On track", "Paused", "Keeper archived"] as const;
  return <>
    <header className="tv-room-head" hidden={view.count === 0 && !open.some(row => tallies.some(state => state === "Paused" ? row.paused : row.state === state))}>
      <h1 className="sr">Common room</h1>
      <p className="tv-quest-standing">
        {view.count > 0 && <span className="tv-standing-lead tv-state-attention"><strong className="tv-big-num">{view.count}</strong> {view.count === 1 ? "ask needs" : "asks need"} you</span>}
        {oldest !== undefined && <span>oldest <strong>{age(oldest, now, true)}</strong></span>}
        {tallies.map(state => [state, open.filter(row => state === "Paused" ? row.paused && row.state !== "Keeper archived" : row.state === state).length] as const)
          .filter(([, n]) => n > 0).map(([state, n]) => <span key={state} className={`tv-state-${STATE_MARK[state].color}`}><StateMark state={state} /> {n} {state.toLowerCase()}</span>)}
        {view.count > 0 && <span>{doneToday.length} ended today</span>}
      </p>
    </header>
    <div className="tv-room-grid">
      <div className="tv-page-stack">
        <section className="tv-surface-section tv-panel" aria-label="Needs you">
          <NeedsPage view={view} unavailable={unavailable} inRoom stepByQuest={steps} focusAsk={ask} motionReady={motionReady} quietTally={tally} />
        </section>
        <section className="tv-surface-section tv-panel" aria-label="Quests">
          <h2 className="tv-col-head"><span>Quests {open.length > 0 && <span className="tv-col-note">{open.length}</span>}</span></h2>
          {open.length ? <QuestRows rows={open} progress={byQuest} unavailable={unavailable} motionReady={progressReady} />
            : <p className="m">No open quests. Bring a goal to the home Keeper.</p>}
          {done.length > 0 && <details className="tv-fold" open={doneOpen} onToggle={event => setDoneOpen(event.currentTarget.open)}>
            <summary>Ended <strong>{done.length}</strong><span className="m">· {endingCounts(done)}{doneToday.length > 0 && ` · ${doneToday.length} today`}</span></summary>
            {doneToday.length > 0 && <QuestRows rows={recentFirst.filter(row => doneToday.includes(row))} progress={byQuest} unavailable={unavailable} />}
            {done.length > doneToday.length && <details className="tv-fold" open={earlierOpen} onToggle={event => setEarlierOpen(event.currentTarget.open)}>
              <summary>Earlier quests ({done.length - doneToday.length})</summary>
              <QuestRows rows={recentFirst.filter(row => !doneToday.includes(row))} progress={byQuest} unavailable={unavailable} />
            </details>}
          </details>}
        </section>
        {outposts.length > 0 && <section className="tv-surface-section tv-panel" aria-label="Outposts">
          <h2 className="tv-col-head"><span className="tv-identity"><Glyph name="standing" size={16} /> Outposts <span className="tv-col-note">{outposts.length}</span></span></h2>
          <QuestRows rows={outposts} progress={byQuest} unavailable={unavailable} motionReady={progressReady} />
        </section>}
      </div>
      <aside className="tv-page-stack" aria-label="Home Keeper and recent changes">
        <section className="tv-surface-section tv-panel">
          <div className="tv-title-row">
            <h2 className="tv-col-head">Home Keeper</h2>
            <div className="tv-title-actions">
              <PageLink className="btn" path="home">{home ? "Open home" : "Start the home Keeper"}</PageLink>
              {home && <ReplaceHomeKeeper key={home.keeper.threadId} standing={home} unavailable={unavailable} compact />}
            </div>
          </div>
          {home && <div className="tv-home-chip">
            <p className="tv-identity"><ClassIcon job="home-keeper" />
              <strong>{home.keeper.name}</strong><Liveness liveness={home.liveness} />
              {(home.paused || home.state === "Keeper archived") && <span><StateWord {...home} /> <HeldTag {...home} /></span>}</p>
          </div>}
        </section>
        <Since />
      </aside>
    </div>
  </>;
}
