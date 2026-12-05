import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { age } from "../../core/marks.ts";
import { compareStanding } from "../../core/needs.ts";
import { projectStanding } from "../../core/standing.ts";
import type { NeedsView, RoomRow, SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { ClassTile } from "../kit/class-icon.tsx";
import { useMinute } from "../surface-clock.ts";
import { NeedsPage } from "./needs.tsx";
import { blockedReason, HeldTag, PageLink, StateMark, StateWord, questPath } from "./sidebar.tsx";
import { Liveness } from "./keeper-bar.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { STATE_MARK } from "../../core/marks.ts";
import { Since } from "./since.tsx";
import { heldStepNumber, Trail, trailParts } from "./trail.tsx";

export function QuestRows({ rows, progress, unavailable }: {
  rows: readonly SurfaceStanding[]; progress: ReadonlyMap<string, RoomRow>; unavailable: boolean;
}) {
  const navigate = useBbNavigate();
  return <ul className="tv-room-rows">{rows.map(row => {
    const { keeper, quest, liveness, openAsks, state } = row;
    const { steps = [], dropped } = progress.get(quest.questId) ?? {};
    const { verified, claimed } = trailParts(steps, false).counts;
    return <li key={quest.questId} className="tv-room-row">
      <StateMark state={state} />
      <div className="tv-room-item">
        <PageLink path={questPath(quest.questId)} className="tv-room-name"><strong>{quest.name}</strong></PageLink>
        <span><StateWord state={state} />{dropped && " · Dropped"} <HeldTag {...row} />
          {openAsks > 0 && ` · ${openAsks} ${openAsks === 1 ? "ask" : "asks"}`}
          {state === "Blocked" && ` · ${blockedReason(row)}`}
        </span>
      </div>
      <div className="tv-room-progress">
        <Trail steps={steps} hasAsk={openAsks > 0} compact />
        {steps.length > 0 ? <span title="Verified and claimed steps">
          {verified}✓ {claimed}○ of {steps.length} <span className="sr">steps</span>
        </span> : <span>No steps yet</span>}
      </div>
      <button type="button" className="btn tv-room-keeper" disabled={unavailable}
        onClick={() => navigate.toThread(keeper.threadId)} aria-label={`Open ${keeper.name}’s thread for ${quest.name} · ${liveness.toLowerCase()}`}>
        <ClassTile job="keeper" /><strong>{keeper.name}</strong><Liveness liveness={liveness} /><Glyph name="external" size={12} className="tv-chip-out" />
      </button>
    </li>;
  })}</ul>;
}

export function Room({ view, progress, unavailable, ask }: { view: NeedsView; progress: readonly RoomRow[]; unavailable: boolean; ask?: string }) {
  const now = useMinute();
  const standings = view.standings.map(row => ({ ...row, ...projectStanding({ ...row, now }) })).sort(compareStanding);
  const home = standings.find(row => row.quest.kind === "home");
  const quests = standings.filter(row => row.quest.kind === "quest");
  const open = quests.filter(row => !row.closed);
  const outposts = standings.filter(row => row.quest.kind === "outpost" && !row.closed);
  const done = quests.filter(row => row.closed);
  const byQuest = new Map(progress.map(row => [row.questId, row]));
  const steps = new Map(progress.map(row => [row.questId, heldStepNumber(row.steps)]));
  const today = new Date(now).toDateString();
  const doneToday = done.filter(row => {
    const at = byQuest.get(row.quest.questId)?.closedAt;
    return at != null && new Date(at).toDateString() === today;
  });
  const oldest = view.queue[0]?.item.createdAt;
  const tallies = ["Blocked", "On track", "Paused"] as const;
  return <>
    <header className="tv-room-head">
      <h1 className="sr">Common room</h1>
      <p className="tv-quest-standing">
        <span className="tv-standing-lead tv-state-attention"><strong className="tv-big-num">{view.count}</strong> {view.count === 1 ? "ask needs" : "asks need"} you</span>
        {oldest !== undefined && <span>oldest <strong>{age(oldest, now, true)}</strong></span>}
        {tallies.map(state => <span key={state} className={`tv-state-${STATE_MARK[state].color}`}><StateMark state={state} /> {open.filter(row => state === "Paused" ? row.paused : row.state === state).length} {state.toLowerCase()}</span>)}
        <span>{doneToday.length} done today</span>
      </p>
    </header>
    <div className="tv-room-grid">
      <div className="tv-page-stack">
        <section className="tv-surface-section" aria-label="Needs you">
          <NeedsPage view={view} unavailable={unavailable} inRoom stepByQuest={steps} focusAsk={ask} />
        </section>
        <section className="tv-surface-section" aria-label="Quests">
          <h2 className="tv-col-head"><span>Quests <span className="tv-col-note">{open.length}</span></span></h2>
          {open.length ? <QuestRows rows={open} progress={byQuest} unavailable={unavailable} />
            : <p className="m">No open quests. Bring a goal to the home Keeper.</p>}
          {done.length > 0 && <details className="tv-fold">
            <summary>Done today <strong>{doneToday.length}</strong><span className="m">· {done.length} in all</span></summary>
            {doneToday.length > 0 && <QuestRows rows={doneToday} progress={byQuest} unavailable={unavailable} />}
            {done.length > doneToday.length && <details className="tv-fold">
              <summary>Earlier quests ({done.length - doneToday.length})</summary>
              <QuestRows rows={done.filter(row => !doneToday.includes(row))} progress={byQuest} unavailable={unavailable} />
            </details>}
          </details>}
        </section>
        {outposts.length > 0 && <section className="tv-surface-section" aria-label="Outposts">
          <h2 className="tv-col-head"><span className="tv-identity"><Glyph name="standing" size={16} /> Outposts <span className="tv-col-note">{outposts.length}</span></span></h2>
          <QuestRows rows={outposts} progress={byQuest} unavailable={unavailable} />
        </section>}
      </div>
      <aside className="tv-page-stack" aria-label="Home Keeper and recent changes">
        <section className="tv-surface-section">
          <h2 className="tv-col-head">Home Keeper</h2>
          <div className="tv-home-card tv-home-chip">
            {home && <p className="tv-identity"><ClassTile job="home-keeper" size={18} />
              <strong>{home.keeper.name}</strong><Liveness liveness={home.liveness} />
              {home.paused && <span><StateWord {...home} /> <HeldTag {...home} /></span>}</p>}
            <PageLink className="btn" path="home">{home ? "Open Home Keeper space" : "Start the home Keeper"}</PageLink>
          </div>
        </section>
        <Since />
      </aside>
    </div>
  </>;
}
