import { experimental_usePluginId, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, type MouseEvent, type ReactNode, type RefObject } from "react";
import { SETTINGS_SECTIONS, type SettingSection } from "../../core/settings.ts";
import { askId } from "../../core/ask.ts";
import type { QuestId } from "../../core/ids.ts";
import { STATE_MARK } from "../../core/marks.ts";
import { compareStanding } from "../../core/needs.ts";
import { endingCounts, projectStanding } from "../../core/standing.ts";
import type { NeedsView, RoomRow, SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { QuestCrest } from "../kit/crest.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { useMinute } from "../surface-clock.ts";
import { useViewValue } from "../view-state.ts";

export const PANEL_PATH = "tavern";
export const questPath = (id: string, ask?: string) => `quest/${id}${ask ? `/ask/${ask}` : ""}`;

export function questRoute(subPath: string): { questId: QuestId; ask?: string; ledger?: boolean; ledgerAnchor?: string; action?: "Replace Keeper" | "Drop" } | null {
  try {
    const [route, id, segment, ask, ...rest] = subPath.split("/").map(decodeURIComponent);
    if (route !== "quest" || !id || !/^qst_[a-zA-Z0-9_-]+$/.test(id) || rest.length) return null;
    if (segment === undefined) return { questId: id as QuestId };
    if (segment === "ask" && askId.safeParse(ask).success) return { questId: id as QuestId, ask };
    if (ask === undefined && (segment === "replace" || segment === "drop"))
      return { questId: id as QuestId, action: segment === "replace" ? "Replace Keeper" : "Drop" };
    if (segment === "ledger" && ask === undefined) return { questId: id as QuestId, ledger: true };
    if (segment === "ledger" && askId.safeParse(ask).success) return { questId: id as QuestId, ledger: true, ledgerAnchor: ask };
  } catch { /* Malformed percent encoding is not a route. */ }
  return null;
}

export function pageRoute(path: string) {
  if (!path || path === "room" || path === "needs") return { kind: "room" as const, ask: undefined };
  const [area, section, ask, ...rest] = path.split("/");
  if (area === "needs" && section === "ask" && !rest.length && askId.safeParse(ask).success) return { kind: "room" as const, ask };
  if (path === "done") return { kind: "done" as const };
  if (path === "insights") return { kind: "insights" as const };
  if (path === "settings" || (area === "settings" && ask === undefined && Object.hasOwn(SETTINGS_SECTIONS, section)))
    return { kind: "settings" as const, section: section as SettingSection | undefined };
  if (path === "home") return { kind: "home" as const };
  if (path === "home/start") return { kind: "home" as const, start: true };
  if (path === "home/goal") return { kind: "home" as const, goal: true };
  const intake = /^home\/intake\/([a-z0-9]+)$/.exec(path);
  if (intake) return { kind: "home" as const, intakeId: intake[1] };
  const quest = questRoute(path);
  return quest ? { kind: "quest" as const, ...quest } : null;
}

export function resolveTavernPath(subPath: string, remembered: string, standings?: readonly SurfaceStanding[]) {
  const path = subPath || (pageRoute(remembered) && remembered) || "room";
  const quest = questRoute(path);
  if (quest && standings && !standings.some(row => row.quest.questId === quest.questId && (subPath || !row.closed))) return "room";
  return path;
}

export function rememberablePath(path: string) {
  const route = pageRoute(path);
  if (route?.kind === "quest") return questPath(route.questId);
  return route?.kind ?? "room";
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
  return paused && state !== "Paused" && state !== "Done" && state !== "Dropped" ? <span className="tv-held">‖ paused</span> : null;
}

export function StateMark({ state }: Pick<SurfaceStanding, "state">) {
  const { glyph, color } = STATE_MARK[state];
  return <span className={`tv-state tv-state-${color}`} aria-hidden="true">{glyph}</span>;
}

export function StateWord({ state }: Pick<SurfaceStanding, "state">) {
  return <strong className={`tv-state-${STATE_MARK[state].color}`}>{state}</strong>;
}

export function blockedReason(row: Pick<SurfaceStanding, "keeperFailed" | "blockedSteps">) {
  return row.keeperFailed ? "Keeper failed" : row.blockedSteps ? "Blocked journal step" : "Quiet with steps open";
}

function NavCount({ count, unit = "ask" }: { count: number; unit?: string }) {
  return count > 0 ? <span className="tv-nav-count"><span aria-hidden="true">{count}</span>
    <span className="sr">{count} {count === 1 ? unit : `${unit}s`}</span></span> : null;
}

function useQuestList(needs: NeedsView | undefined) {
  const now = useMinute();
  return (needs?.standings ?? []).map(row => ({ ...row, ...projectStanding({ ...row, now }) })).sort(compareStanding);
}

function navWording(row: SurfaceStanding, name = row.label ?? row.quest.name) {
  return `${name} · ${row.state}${row.paused && !row.closed && row.state !== "Paused" ? " ‖ paused" : ""}${row.openAsks ? ` · ${row.openAsks} ${row.openAsks === 1 ? "ask" : "asks"}` : ""}`;
}

/** Grows the nav to the spare height of bb's sidebar scroll area, so Settings sits at its bottom; it never adds a scrollbar. */
function useFillScrollArea(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const nav = ref.current;
    let area = nav?.parentElement ?? null;
    while (area && !/auto|scroll/.test(getComputedStyle(area).overflowY)) area = area.parentElement;
    if (!nav || !area || typeof ResizeObserver === "undefined") return;
    const scroller = area;
    const fit = () => {
      nav.style.minHeight = "";
      const top = scroller.getBoundingClientRect().top - scroller.scrollTop;
      const used = Math.max(0, ...[...scroller.children].map(child => child.getBoundingClientRect().bottom - top));
      const spare = Math.floor(scroller.clientHeight - used - parseFloat(getComputedStyle(scroller).paddingBottom || "0"));
      if (spare > 0) nav.style.minHeight = `${nav.offsetHeight + spare}px`;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(scroller);
    for (const child of nav.children) observer.observe(child);
    return () => observer.disconnect();
  }, [ref]);
}

export function PageSidebar({ needs, route, progress }: { needs?: NeedsView; route: string; progress?: readonly RoomRow[] }) {
  const nav = useRef<HTMLElement>(null);
  useFillScrollArea(nav);
  const ordered = useQuestList(needs);
  const current = questRoute(route)?.questId;
  const [doneOpen, setDoneOpen] = useViewValue<boolean>("done", false);
  const held = (row: SurfaceStanding) => row.paused && !row.closed && row.state !== "Paused";
  const stepsByQuest = new Map(progress?.map(({ questId, steps }) => [questId, steps]));
  const rows = (entries: SurfaceStanding[]) => <ul className="tv-nav-list">{entries.map(row => {
    const steps = stepsByQuest.get(row.quest.questId) ?? [];
    const verified = steps.filter(step => step.status === "verified").length;
    return <li key={row.quest.questId}>
    <PageLink path={questPath(row.quest.questId)} current={row.quest.questId === current} className="tv-nav-row tv-nav-quest">
      <span className="tv-crest-label"><span className="tv-nav-crest"><QuestCrest {...row.quest} size={16}
        change={{ state: JSON.stringify([row.state, row.openAsks, row.oldestAt, row.liveness]) }} /><StateMark state={row.state} /></span>
        <span className="tv-nav-name" title={row.label ?? row.quest.name}>{row.label ?? row.quest.name}</span></span>
      <span className="tv-nav-state"><StateWord state={row.state} />
        {held(row) && <span className="tv-held"><span aria-hidden="true">‖</span><span className="sr">paused</span></span>}
      </span>
      <NavCount count={row.openAsks} />
      {steps.length > 0 && <>
        <span className={`tv-nav-progress tv-state-${STATE_MARK[row.state].color}`} aria-hidden="true" style={{ "--tv-progress": `${verified / steps.length * 100}%` } as React.CSSProperties} />
        <span className="sr">{`${verified} of ${steps.length} ${steps.length === 1 ? "step" : "steps"} verified`}</span>
      </>}
    </PageLink>
  </li>; })}</ul>;
  const home = ordered.find(row => row.quest.kind === "home");
  const quests = ordered.filter(row => row.quest.kind === "quest");
  const outposts = ordered.filter(row => row.quest.kind === "outpost" && !row.closed);
  const done = ordered.filter(row => row.closed && row.quest.kind !== "home");
  return <nav ref={nav} className="tavern tv-surface-nav" aria-label="Tavern">
    <PageLink path="room" current={pageRoute(route)?.kind === "room"} className="tv-nav-row tv-nav-top">
      <Glyph name="hearth" size={16} className="tv-nav-icon" /><span className="tv-nav-name">Common room</span>
      {needs && <span className="tv-nav-count tv-nav-needs-count"><span aria-hidden="true">{needs.count}</span>
        <span className="sr">{needs.count} need you</span></span>}
    </PageLink>
    <PageLink path="home" current={pageRoute(route)?.kind === "home" || (!!home && home.quest.questId === current)} className="tv-nav-row tv-nav-top">
      <ClassIcon job="home-keeper" size={16} />
      <span className="tv-nav-name">Home Keeper{home && <span className="tv-nav-keeper"> · {home.keeper.name}</span>}</span>
      {home?.state === "Keeper archived" && <span className="tv-nav-state"><StateWord {...home} /></span>}
      {home?.paused && <><span className="sr">{home.state}, paused</span><span className="tv-held" aria-hidden="true">‖</span></>}
      <NavCount count={home?.openAsks ?? 0} />
    </PageLink>
    <h2>Quests</h2>
    {rows(quests.filter(row => !row.closed))}
    {outposts.length > 0 && <><h2 className="tv-identity"><Glyph name="standing" size={14} /> Outposts</h2>{rows(outposts)}</>}
    {done.length > 0 && <details className="tv-nav-done" open={doneOpen} onToggle={event => setDoneOpen(event.currentTarget.open)}>
      <summary className="tv-nav-row">
        <span className="tv-nav-name" title={endingCounts(done)}>Ended</span><span className="tv-nav-count">{done.length}</span></summary>
      <PageLink path="done" current={route === "done"} className="tv-nav-row">Open ended quests</PageLink>
      {rows(done)}
    </details>}
    <PageLink path="insights" current={route === "insights"} className="tv-nav-row tv-nav-insights">
      <Glyph name="tick" size={16} className="tv-nav-icon" /><span className="tv-nav-name">Insights</span>
    </PageLink>
    <PageLink path="settings" current={pageRoute(route)?.kind === "settings"} className="tv-nav-row tv-nav-settings">
      <Glyph name="sliders" size={16} className="tv-nav-icon" /><span className="tv-nav-name">Settings</span>
    </PageLink>
  </nav>;
}

export function GoTo({ needs, route }: { needs?: NeedsView; route: string }) {
  const navigate = useBbNavigate();
  const ordered = useQuestList(needs);
  const current = questRoute(route)?.questId;
  const page = pageRoute(route);
  const home = ordered.find(row => row.quest.kind === "home");
  const quests = ordered.filter(row => row.quest.kind === "quest");
  const outposts = ordered.filter(row => row.quest.kind === "outpost" && !row.closed);
  const done = ordered.filter(row => row.closed && row.quest.kind !== "home");
  const selected = current ? home?.quest.questId === current ? "home" : questPath(current) : page?.kind ?? "room";
  const option = (row: SurfaceStanding) => <option key={row.quest.questId} value={questPath(row.quest.questId)}>{navWording(row)}</option>;
  return <label className="tv-go-to">Go to
    <select value={selected} onChange={event => {
      navigate.toPluginPanel(PANEL_PATH, { subPath: event.target.value });
    }}>
      <option value="room">Common room{needs && ` (${needs.count})`}</option>
      <option value="home">{home && (home.paused || home.state === "Keeper archived") ? navWording(home, "Home Keeper") : `Home Keeper${home?.openAsks ? ` (${home.openAsks})` : ""}`}</option>
      <optgroup label="Quests">{quests.filter(row => !row.closed).map(option)}</optgroup>
      {outposts.length > 0 && <optgroup label="Outposts">{outposts.map(option)}</optgroup>}
      {done.length > 0 && <optgroup label={`Ended (${endingCounts(done)})`}><option value="done">Open ended quests</option>{done.map(option)}</optgroup>}
      <option value="insights">Insights</option>
      <option value="settings">Settings</option>
    </select>
  </label>;
}
