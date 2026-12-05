import { experimental_usePluginId, useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { MouseEvent, ReactNode } from "react";
import { askId } from "../../core/ask.ts";
import type { QuestId } from "../../core/ids.ts";
import { STATE_MARK } from "../../core/marks.ts";
import { compareStanding } from "../../core/needs.ts";
import { projectStanding } from "../../core/standing.ts";
import type { NeedsView, SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { useMinute } from "../surface-clock.ts";

export const PANEL_PATH = "tavern";
export const questPath = (id: string, ask?: string) => `quest/${id}${ask ? `/ask/${ask}` : ""}`;

export function questRoute(subPath: string): { questId: QuestId; ask?: string } | null {
  try {
    const [route, id, segment, ask, ...rest] = subPath.split("/").map(decodeURIComponent);
    if (route !== "quest" || !id || !/^qst_[a-zA-Z0-9_-]+$/.test(id) || rest.length) return null;
    if (segment === undefined) return { questId: id as QuestId };
    if (segment === "ask" && askId.safeParse(ask).success) return { questId: id as QuestId, ask };
  } catch { /* Malformed percent encoding is not a route. */ }
  return null;
}

export function PageLink({ path, children, current, className }: {
  path: string; children: ReactNode; current?: boolean; className?: string;
}) {
  const navigate = useBbNavigate();
  const plugin = experimental_usePluginId();
  const click = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate.toPluginPanel(PANEL_PATH, { subPath: path });
  };
  return <a className={className} href={`/plugins/${plugin}/${PANEL_PATH}${path ? `/${path}` : ""}`}
    aria-current={current ? "page" : undefined} onClick={click}>{children}</a>;
}

export function HeldTag({ state, paused }: Pick<SurfaceStanding, "state" | "paused">) {
  return paused && state !== "Paused" && state !== "Done" ? <span className="tv-held">‖ paused</span> : null;
}

export function StateMark({ state }: Pick<SurfaceStanding, "state">) {
  const { glyph, color } = STATE_MARK[state];
  return <span className={`tv-state tv-state-${color}`} aria-hidden="true">{glyph}</span>;
}

export function StateWord({ state }: Pick<SurfaceStanding, "state">) {
  return <strong className={`tv-state-${STATE_MARK[state].color}`}>{state}</strong>;
}

function useQuestList(needs: NeedsView | undefined) {
  const now = useMinute();
  return (needs?.standings ?? []).map(row => ({ ...row, ...projectStanding({ ...row, now }) })).sort(compareStanding);
}

function navWording(row: SurfaceStanding) {
  return `${row.quest.name} · ${row.state}${row.paused && row.state !== "Paused" && row.state !== "Done" ? " ‖ paused" : ""}${row.openAsks ? ` · ${row.openAsks} ${row.openAsks === 1 ? "ask" : "asks"}` : ""}`;
}

export function PageSidebar({ needs, route }: { needs?: NeedsView; route: string }) {
  const ordered = useQuestList(needs);
  const current = questRoute(route)?.questId;
  const rows = (entries: SurfaceStanding[]) => <ul>{entries.map(row => <li key={row.quest.questId}>
    <PageLink path={questPath(row.quest.questId)} current={row.quest.questId === current} className="tv-quest-link">
      <StateMark state={row.state} />
      <span><strong title={row.quest.title}>{row.quest.name}</strong><span className="tv-nav-detail">
        <StateWord state={row.state} /> <HeldTag {...row} />
      </span></span>
      {row.openAsks > 0 && <span className="tv-nav-asks">{row.openAsks} {row.openAsks === 1 ? "ask" : "asks"}</span>}
    </PageLink>
  </li>)}</ul>;
  const home = ordered.find(row => row.quest.kind === "home");
  const quests = ordered.filter(row => row.quest.kind !== "home");
  const done = quests.filter(row => row.closed);
  return <nav className="tavern tv-surface-nav" aria-label="Tavern">
    <PageLink path="" current={!route || route === "needs"} className="tv-nav-needs">Needs you {needs && <span className="tv-count-pill">{needs.count}</span>}</PageLink>
    {home && <PageLink path={questPath(home.quest.questId)} current={home.quest.questId === current} className="tv-nav-needs">
      Home Keeper {home.openAsks > 0 && <span className="tv-nav-asks">{home.openAsks} {home.openAsks === 1 ? "ask" : "asks"}</span>}
    </PageLink>}
    {rows(quests.filter(row => !row.closed))}
    {done.length > 0 && <details><summary>Done ({done.length})</summary>{rows(done)}</details>}
  </nav>;
}

export function GoTo({ needs, route }: { needs?: NeedsView; route: string }) {
  const navigate = useBbNavigate();
  const ordered = useQuestList(needs);
  const current = questRoute(route)?.questId;
  return <label className="tv-go-to">Go to
    <select value={current ? questPath(current) : ""} onChange={event =>
      navigate.toPluginPanel(PANEL_PATH, { subPath: event.target.value })}>
      <option value="">Needs you{needs && ` (${needs.count})`}</option>
      {ordered.filter(row => row.quest.kind === "home").map(row => <option key={row.quest.questId} value={questPath(row.quest.questId)}>
        Home Keeper{row.openAsks ? ` (${row.openAsks})` : ""}
      </option>)}
      {ordered.filter(row => row.quest.kind !== "home").map(row => <option key={row.quest.questId} value={questPath(row.quest.questId)}>{navWording(row)}</option>)}
    </select>
  </label>;
}
