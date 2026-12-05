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

export function questRoute(subPath: string): { questId: QuestId; ask?: string; ledger?: boolean; ledgerQuery?: string } | null {
  try {
    const [route, id, segment, ask, ...rest] = subPath.split("/").map(decodeURIComponent);
    if (route !== "quest" || !id || !/^qst_[a-zA-Z0-9_-]+$/.test(id) || rest.length) return null;
    if (segment === undefined) return { questId: id as QuestId };
    if (segment === "ask" && askId.safeParse(ask).success) return { questId: id as QuestId, ask };
    if (segment === "ledger" && ask === undefined) return { questId: id as QuestId, ledger: true };
    if (segment === "ledger" && askId.safeParse(ask).success) return { questId: id as QuestId, ledger: true, ledgerQuery: ask };
  } catch { /* Malformed percent encoding is not a route. */ }
  return null;
}

export function pageRoute(path: string) {
  if (!path || path === "needs") return { kind: "room" as const, ask: undefined };
  const [area, section, ask, ...rest] = path.split("/");
  if (area === "needs" && section === "ask" && !rest.length && askId.safeParse(ask).success) return { kind: "room" as const, ask };
  if (path === "home") return { kind: "home" as const };
  if (path === "home/goal") return { kind: "home" as const, goal: true };
  const intake = /^home\/intake\/([a-z0-9]+)$/.exec(path);
  if (intake) return { kind: "home" as const, intakeId: intake[1] };
  const quest = questRoute(path);
  return quest ? { kind: "quest" as const, ...quest } : null;
}

const settingsPath = (plugin: string) => `/settings/plugins/${encodeURIComponent(plugin)}`;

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

function navWording(row: SurfaceStanding, name = row.quest.name) {
  return `${name} · ${row.state}${row.paused && row.state !== "Paused" && row.state !== "Done" ? " ‖ paused" : ""}${row.openAsks ? ` · ${row.openAsks} ${row.openAsks === 1 ? "ask" : "asks"}` : ""}`;
}

export function PageSidebar({ needs, route }: { needs?: NeedsView; route: string }) {
  const ordered = useQuestList(needs);
  const current = questRoute(route)?.questId;
  const plugin = experimental_usePluginId();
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
  const quests = ordered.filter(row => row.quest.kind === "quest");
  const outposts = ordered.filter(row => row.quest.kind === "outpost" && !row.closed);
  const done = ordered.filter(row => row.closed && row.quest.kind !== "home");
  return <nav className="tavern tv-surface-nav" aria-label="Tavern">
    <PageLink path="" current={pageRoute(route)?.kind === "room"} className="tv-nav-needs">Common room {needs && <span className="tv-count-pill" aria-label={`${needs.count} need you`}>{needs.count}</span>}</PageLink>
    <PageLink path="home" current={pageRoute(route)?.kind === "home" || (!!home && home.quest.questId === current)} className="tv-nav-needs">
      Home Keeper {home?.paused && <span className="tv-nav-detail"><StateWord {...home} /> <HeldTag {...home} /></span>}
      {!!home?.openAsks && <span className="tv-nav-asks">{home.openAsks} {home.openAsks === 1 ? "ask" : "asks"}</span>}
    </PageLink>
    <h2>Quests</h2>
    {rows(quests.filter(row => !row.closed))}
    {outposts.length > 0 && <><h2>Outposts</h2>{rows(outposts)}</>}
    {done.length > 0 && <details><summary>Done ({done.length})</summary>{rows(done)}</details>}
    <a className="tv-nav-needs" href={settingsPath(plugin)}>Settings</a>
  </nav>;
}

export function GoTo({ needs, route }: { needs?: NeedsView; route: string }) {
  const navigate = useBbNavigate();
  const ordered = useQuestList(needs);
  const plugin = experimental_usePluginId();
  const current = questRoute(route)?.questId;
  const home = ordered.find(row => row.quest.kind === "home");
  const quests = ordered.filter(row => row.quest.kind === "quest");
  const outposts = ordered.filter(row => row.quest.kind === "outpost" && !row.closed);
  const done = ordered.filter(row => row.closed && row.quest.kind !== "home");
  const selected = pageRoute(route)?.kind === "home" || (current && home?.quest.questId === current) ? "home" : current ? questPath(current) : "";
  const option = (row: SurfaceStanding) => <option key={row.quest.questId} value={questPath(row.quest.questId)}>{navWording(row)}</option>;
  return <label className="tv-go-to">Go to
    <select value={selected} onChange={event => {
      const selected = event.target.value;
      if (selected === "settings") window.location.assign(settingsPath(plugin));
      else navigate.toPluginPanel(PANEL_PATH, { subPath: selected });
    }}>
      <option value="">Common room{needs && ` (${needs.count})`}</option>
      <option value="home">{home?.paused ? navWording(home, "Home Keeper") : `Home Keeper${home?.openAsks ? ` (${home.openAsks})` : ""}`}</option>
      <optgroup label="Quests">{quests.filter(row => !row.closed).map(option)}</optgroup>
      {outposts.length > 0 && <optgroup label="Outposts">{outposts.map(option)}</optgroup>}
      {done.length > 0 && <optgroup label={`Done (${done.length})`}>{done.map(option)}</optgroup>}
      <option value="settings">Settings</option>
    </select>
  </label>;
}
