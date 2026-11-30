import { experimental_usePluginId, experimental_useRpcQuery, useBbNavigate, type ExperimentalPageTitle, type PluginAppBuilder, type PluginHomepageSectionProps, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { rpcContract, type Room } from "../../shared/contract";
import { QuestRow, questNeedYouCount, rememberCount, useRegistry } from "../kit";
import { ClosingTimeSheet, ClosedDigest } from "./closing";
import { ClassEditTab } from "./class-editor";
import { CLASS_EDIT_TAB, CLOSING_TAB, CharacterVoiceTab, ClosingTimeTab, REPORTS_TAB, VOICE_TAB, useOpenPanelTab } from "./panels";
import { ReportsTab } from "./reports";
import { isPresentationProblem } from "./authorship";
import { Empty, PageButton, ReadState, type Registry, plural } from "./common";
import { TheMap } from "./connections";
import { MobileNav, TavernNavItems } from "./nav";
import { PageGlyph } from "./glyphs";
import { boardQuestState, decodePageRoute, isFinished, needYouCount, questShortName, questsIn, restoreVerdict, type PageRoute, type QuestTarget } from "./model";
import { QuestAwayNotes } from "./away";
import { MapSkeleton, PageLoad, QuestSkeleton, RoomSkeleton, RouteSkeleton, SKEL, SideNavSkeleton, StartCardsSkeleton, TaleSkeleton, FoldLoad, useRememberSideNav, useRememberShape } from "./skeletons";
import { PanelStateProvider, panelStorageKey, readPanel, rememberPath, useRestoreScroll } from "./panel-state";
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { InsightsPage } from "./insights";
import { SettingsPage } from "./settings";
import { QuestPage, ReturnedList } from "./quest";
import { TalePage } from "./tale";
import { CommonRoom } from "./room";
import { AnswersPage } from "./answers";
import { ClassStartCards } from "./start";
import { useStartKeeper } from "../kit/keeper-draft";
import { CharacterSheetEditor, CharacterSheets, ClassDetail, ClassesList } from "./sheets";
import { OverridesList } from "./overrides";
import { StopAllControls } from "./stop-all";
import { StartQuest } from "./start-quest";
import { MachinesPage } from "./machines";
import { MemoryPage } from "./durable-memory";
import { narrowTitle, useFoldedHeader, useNarrowTitle, usePageColumn } from "./page-title";
import "./page.css";

import { RavenView } from "./ravens";

export function TavernSidebar({ subPath }: PluginNavPanelProps) {
  const pluginId = experimental_usePluginId();
  const room = experimental_useRpcQuery({ contract: rpcContract, method: "room", input: {} });
  const registry = useRegistry();
  const navRef = useRef<HTMLElement>(null);
  useRememberSideNav(navRef, !!room.data);
  return <PanelStateProvider value={panelStorageKey(pluginId)}><nav ref={navRef} className="tavern tv-page tv-sidebar" aria-label="Tavern navigation">
    <TavernNavItems subPath={subPath} room={room.data} registry={registry.data} loading={!room.error && <SideNavSkeleton />} error={!room.data && room.error && <ReadState error={room.error} retry={room.refetch} />} />
  </nav></PanelStateProvider>;
}

export { questShortName } from "./model";

/** Breadcrumbs after bb's "Tavern": the page's place, and the quest's short name on quest pages and tales. */
export function useTavernPageTitle({ subPath }: PluginNavPanelProps) {
  const route = decodePageRoute(subPath);
  const room = experimental_useRpcQuery({ contract: rpcContract, method: "room", input: {} });
  const registry = useRegistry();
  const root = "/plugins/tavern/tavern";
  const id = route.kind === "quest" || route.kind === "tale" ? route.id : null;
  const inRoom = id && room.data ? questsIn(room.data).find((q) => q.id === id) : undefined;
  // A quest the room no longer lists (sent to the cellar) still has a name: its own detail, which the page fetches anyway.
  const detail = experimental_useRpcQuery({ contract: rpcContract, method: "boardQuest", input: { id: id ?? "" }, enabled: !!id && !!room.data && !inRoom });
  const quest = inRoom ?? detail.data?.quest;
  const narrow = useFoldedHeader();
  const full = ((): ExperimentalPageTitle | null => { switch (route.kind) {
    case "room": return { title: "Common room" };
    case "map": return { title: "The map" };
    case "returned": return { title: "Returned" };
    case "archive": return { title: "Cellar" };
    case "characters": return { title: "Character sheets" };
    case "classes": return { title: "Classes" };
    case "closing": return { title: "Closing time" };
    case "digest": return { title: "While closed" };
    case "insights": return { title: "Insights" };
    case "machines": return { title: "Where work runs" };
    case "memory": return { title: "Memory" };
    case "answers": return { title: "Search answers" };
    case "raven": return { title: `Raven ${route.id}` };
    case "quest": return { breadcrumbs: [{ label: "Quests", to: root }, { label: quest ? questShortName(quest) : "Quest" }] };
    // The returned list holds stopped quests too; the first step says how this one ended.
    case "tale": return { breadcrumbs: [{ label: quest?.phase === "stopped" ? "Stopped" : "Returned", to: `${root}/returned` }, { label: quest ? questShortName(quest) : "Quest", to: `${root}/quest/${encodeURIComponent(route.id)}` }, { label: "The tale" }] };
    case "character": return { breadcrumbs: [{ label: "Character sheets", to: `${root}/characters` }, { label: registry.data?.characters.find((c) => c.id === route.id)?.name ?? route.id }] };
    case "class": return { breadcrumbs: [{ label: "Classes", to: `${root}/classes` }, { label: registry.data?.classes.find((c) => c.id === route.id)?.label ?? route.id }] };
    default: return null;
  } })();
  return narrow ? narrowTitle(full) : full;
}

export function TavernHeader({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const openTab = useOpenPanelTab();
  const registry = useRegistry();
  const start = useStartKeeper(registry.data?.classes.find(cls => cls.id === "keeper"));
  // On a phone, Closing time stays in Tavern pages so the title bar has room.
  const narrow = useNarrowTitle(), folded = useFoldedHeader();
  return <div className={`tavern tv-page tv-head${folded ? " fold" : ""}`}>
    {!narrow && <button type="button" className="btn ghost" onClick={() => { if (!openTab(CLOSING_TAB)) navigate.toPluginPanel("tavern", { subPath: "closing" }); }} title="Closing time (away): opens the sheet in the side panel, beside the page" aria-label="Closing time"><PageGlyph name="lantern" /><span>Closing time</span></button>}
    {decodePageRoute(subPath).kind === "room" && <StopAllControls />}
    <StartQuest startKeeper={start} />
  </div>;
}

function QuestRoute({ id, summaryId, askId, target, tale, registry, room }: { id: string; summaryId?: string; askId?: string; target?: QuestTarget; tale: boolean; registry: Registry; room: Room | undefined }) {
  const query = experimental_useRpcQuery({ contract: rpcContract, method: "boardQuest", input: { id, ...(tale ? {} : { refreshPullRequests: true }) } });
  const refetch = useRef(query.refetch);
  refetch.current = query.refetch;
  const recheck = useCallback(() => refetch.current(), []);
  const ended = query.data ? isFinished(query.data.quest.phase) : undefined;
  useEffect(() => { if (ended !== undefined) rememberCount(SKEL.finished(id), ended ? 1 : 0); }, [id, ended]);
  return query.data ? <>{query.error && <div className="tv-problem" role="alert" data-stuck>Refresh failed: {query.error.message}. Showing the last loaded quest.<button type="button" className="btn sm" onClick={() => void query.refetch()}>Retry</button></div>}{!tale && room && <QuestAwayNotes room={room} registry={registry} questId={id} />}{tale ? <Surface.TalePage detail={query.data} registry={registry} room={room} /> : <Surface.QuestPage detail={query.data} registry={registry} room={room} summaryId={summaryId} askId={askId} target={target} recheck={recheck} />}</> : <PageLoad error={query.error} retry={query.refetch} skeleton={questSkeleton(id, tale, room)} label={tale ? "the tale" : "the quest"} />;
}
/** A quest route's skeleton: the tale's, or the record's when the room already says the quest has ended, else the live page's. */
function questSkeleton(id: string, tale: boolean, room: Room | undefined) {
  if (tale) return <TaleSkeleton id={id} />;
  const phase = room ? questsIn(room).find((q) => q.id === id)?.phase : undefined;
  return <QuestSkeleton id={id} finished={phase === undefined ? undefined : isFinished(phase)} />;
}
const ROUTE_LABEL: Partial<Record<PageRoute["kind"], string>> = { characters: "the character sheets", classes: "the classes", class: "the class", character: "the character sheet", returned: "the returned quests", archive: "the cellar", closing: "Closing time", digest: "the digest" };
/** The surface a route's shape is remembered under, and its root, for its skeleton next time (see useRememberShape). */
function shapeOf(route: PageRoute): [string | null, string] {
  if (route.kind === "quest") return [`quest:${route.id}`, ".tv-quest"];
  if (route.kind === "tale") return [`tale:${route.id}`, ".tv-tale-page"];
  const roots: Partial<Record<PageRoute["kind"], string>> = { room: ".tv-room", map: ".tv-map", insights: ".tv-insights", characters: ".tv-sheets", classes: ".tv-classes", class: ".tv-classd", character: ".tv-sheet", returned: ".tv-returned", archive: ".tv-returned", closing: ".tv-closing", digest: ".tv-digest" };
  const root = roots[route.kind];
  return root ? ["id" in route ? `${route.kind}:${route.id}` : route.kind, root] : [null, ""];
}
/** The skeleton for a route still waiting on the registry or the room; null keeps the plain line for pages without one. */
function routeSkeleton(route: PageRoute, room: Room | undefined): { skeleton: ReactNode; label: string } | null {
  if (route.kind === "room") return { skeleton: <RoomSkeleton />, label: "the common room" };
  if (route.kind === "map") return { skeleton: <MapSkeleton />, label: "the map" };
  if (route.kind === "quest" || route.kind === "tale") return { skeleton: questSkeleton(route.id, route.kind === "tale", room), label: route.kind === "tale" ? "the tale" : "the quest" };
  const label = ROUTE_LABEL[route.kind];
  if (!label) return null;
  return { skeleton: <RouteSkeleton kind={route.kind as Parameters<typeof RouteSkeleton>[0]["kind"]} id={"id" in route ? route.id : undefined} />, label };
}
/** The route to reopen when the panel opens at its bare root (bb's rail always does), or null to show the common room. */
function useRestoreRoute(key: string, subPath: string, room: { data?: Room; error: unknown }, registry: { data?: Registry; error: unknown }) {
  const navigate = useBbNavigate();
  const remembered = () => { const path = readPanel(key).path; return subPath === "" && path && path !== "room" ? path : null; };
  const [target, setTarget] = useState<string | null>(remembered);
  useEffect(() => { setTarget(remembered()); }, [key, subPath]); // eslint-disable-line react-hooks/exhaustive-deps
  const verdict = target ? restoreVerdict(target, room.data, registry.data) : null;
  const unknowable = verdict === "wait" && ((!!room.error && !room.data) || (!!registry.error && !registry.data));
  const give = verdict === "stale" || unknowable;
  useEffect(() => {
    if (!target) return;
    if (verdict === "ok") navigate.toPluginPanel("tavern", { subPath: target.split("/").map(decodeURIComponent).join("/"), replace: true });
    else if (give) { rememberPath(key, "room"); setTarget(null); }
  }, [target, verdict, give]); // eslint-disable-line react-hooks/exhaustive-deps
  return target && !give ? target : null;
}

/**
 * The page's surfaces, memoized. bb's room query re-renders the page shell when a fetch starts and on every tick, and an unchanged
 * refetch hands back the same room and registry objects (structural sharing), so the surfaces skip both. Their props are only those
 * objects, ids and strings, never a fresh object or callback. Texts in them that read the clock keep their own minute clock.
 */
const Surface = {
  CommonRoom: memo(CommonRoom), TheMap: memo(TheMap), ReturnedList: memo(ReturnedList), CharacterSheets: memo(CharacterSheets),
  CharacterSheetEditor: memo(CharacterSheetEditor), ClassesList: memo(ClassesList), ClassDetail: memo(ClassDetail),
  ClosingTimeSheet: memo(ClosingTimeSheet), ClosedDigest: memo(ClosedDigest), QuestRoute: memo(QuestRoute),
  InsightsPage: memo(InsightsPage), MachinesPage: memo(MachinesPage), MemoryPage: memo(MemoryPage),
  // Inside QuestRoute, whose own quest query re-renders it the same way.
  QuestPage: memo(QuestPage), TalePage: memo(TalePage),
};

export function TavernPage({ subPath }: PluginNavPanelProps) {
  const route = decodePageRoute(subPath);
  const registry = useRegistry();
  const room = experimental_useRpcQuery({ contract: rpcContract, method: "room", input: {} });
  const key = panelStorageKey(experimental_usePluginId());
  const restoring = useRestoreRoute(key, subPath, room, registry);
  const here = subPath || "room";
  const deep = route.kind === "quest" && !!(route.askId || route.summaryId || route.target);
  const remembered = deep && route.kind === "quest" ? `quest/${encodeURIComponent(route.id)}` : here;
  useEffect(() => { if (!restoring && route.kind !== "missing") rememberPath(key, remembered); }, [key, remembered, restoring, route.kind]);
  const scroller = useRef<HTMLElement>(null);
  const routeContent = useRef<HTMLDivElement>(null);
  usePageColumn(scroller);
  const [surface, root] = shapeOf(route);
  useRememberShape(scroller, surface, root);
  useRestoreScroll(key, scroller, here, !deep && !restoring && !!registry.data && (!!room.data || route.kind === "insights"));
  let body;
  if (route.kind === "missing") body = <><h1>Page not found</h1><PageButton path="room">Back to the common room</PageButton></>;
  else if (route.kind === "insights") body = <Surface.InsightsPage />;
  else if (route.kind === "memory") body = <Surface.MemoryPage />;
  else if (route.kind === "answers") body = <AnswersPage />;
  else if (route.kind === "raven") body = <RavenView id={route.id} />;
  else if (route.kind === "overrides") body = <OverridesList />;
  else if (route.kind === "machines") body = <Surface.MachinesPage rule={route.rule} hire={route.hire} />;
  else if (!registry.data) { const sk = routeSkeleton(route, room.data); body = sk ? <PageLoad error={registry.error} retry={registry.refetch} {...sk} /> : <ReadState error={registry.error} retry={registry.refetch} />; }
  else if (route.kind === "quest" || route.kind === "tale") body = <Surface.QuestRoute key={route.id} id={route.id} summaryId={route.summaryId} askId={route.askId} target={route.target} tale={route.kind === "tale"} registry={registry.data} room={room.data} />;
  else if (route.kind === "classes") body = <Surface.ClassesList registry={registry.data} />;
  else if (route.kind === "class") body = <Surface.ClassDetail key={here} id={route.id} scope={route.scope} registry={registry.data} />;
  else if (!room.data) { const sk = routeSkeleton(route, undefined); body = sk ? <PageLoad error={room.error} retry={room.refetch} {...sk} /> : <ReadState error={room.error} retry={room.refetch} />; }
  else if (route.kind === "map") body = <Surface.TheMap room={room.data} registry={registry.data} />;
  else if (route.kind === "returned" || route.kind === "archive") body = <Surface.ReturnedList key={route.kind} room={room.data} registry={registry.data} initialView={route.kind === "archive" ? "archive" : "board"} />;
  else if (route.kind === "characters") body = <Surface.CharacterSheets room={room.data} registry={registry.data} />;
  else if (route.kind === "character") body = <Surface.CharacterSheetEditor key={here} id={route.id} scope={route.scope} room={room.data} registry={registry.data} />;
  else if (route.kind === "closing") body = <Surface.ClosingTimeSheet room={room.data} registry={registry.data} />;
  else if (route.kind === "digest") body = <Surface.ClosedDigest room={room.data} registry={registry.data} />;
  else body = <Surface.CommonRoom room={room.data} registry={registry.data} />;
  if (restoring) body = <p className="tv-empty" role="status">Opening where you left off…</p>;
  return <PanelStateProvider value={key}><main ref={scroller} className="tavern tv-page tv-page-root"><div className="tv-pagebody">
    <MobileNav subPath={subPath} room={room.data} registry={registry.data} onPage={() => routeContent.current?.focus({ preventScroll: true })} />
    <div className="tv-route-content" ref={routeContent} tabIndex={-1}>
      {registry.error && registry.data && <div className="tv-problem" role="alert" data-stuck>Registry refresh failed: {registry.error.message}. Showing the last loaded definitions.<button type="button" className="btn sm" onClick={() => void registry.refetch()}>Retry</button></div>}
      {room.error && room.data && <div className="tv-problem" role="alert" data-stuck>Room refresh failed: {room.error.message}. Showing the last loaded board.<button type="button" className="btn sm" onClick={() => void room.refetch()}>Retry</button></div>}
      {registry.data?.problems.filter((p) => !isPresentationProblem(p)).map((p, i) => <p className="tv-problem" role="alert" key={`${p.path}:${i}`}>{p.path}: {p.message}</p>)}
      {body}
    </div>
  </div></main></PanelStateProvider>;
}
export function useTavernBadge() {
  const query = experimental_useRpcQuery({ contract: rpcContract, method: "attentionCount", input: {} });
  const count = query.data?.count ?? 0;
  return count > 0 ? { count, tone: "critical" as const, label: `${count} need you` } : null;
}
export function TavernHomepage(_props: PluginHomepageSectionProps) {
  const registry = useRegistry();
  const room = experimental_useRpcQuery({ contract: rpcContract, method: "room", input: {} });
  const data = room.data;
  const quests = data ? data.keepers.flatMap(keeper => keeper.boardQuests.filter(quest => boardQuestState(keeper, quest) === "active").map(quest => ({ quest, keeper }))).sort((a, b) => Number(questNeedYouCount(b.quest, data.asks) > 0) - Number(questNeedYouCount(a.quest, data.asks) > 0) || b.quest.updatedAt - a.quest.updatedAt) : [];
  return <section className="tavern tv-page tv-homepage" aria-label="Tavern">
    <header className="tv-colh"><h2>Start with a class <span className="anc">thread type</span></h2><span className="tv-colh-aside">your draft stays here until you send</span><span className="tv-sp" /><PageButton path="room" className="ghost sm" glyph="home">{room.data ? `${needYouCount(room.data)} need you` : "The common room"}</PageButton></header>
    {registry.data ? <ClassStartCards registry={registry.data} /> : <FoldLoad error={registry.error} retry={registry.refetch} label="the classes"><StartCardsSkeleton /></FoldLoad>}
    {room.data ? quests.length > 0 && <><header className="tv-colh" style={{ marginTop: 12 }}><h3>Quests on the board <span className="anc">goals</span></h3><span className="tv-count">{plural(quests.length, "quest")}</span></header><div className="tv-card tv-homequests">{registry.data ? quests.map(({ quest, keeper }) => <QuestRow key={quest.id} quest={quest} room={room.data!} registry={registry.data!} keeper={keeper} showKeeper />) : <ReadState error={registry.error} retry={registry.refetch} />}</div></> : <ReadState error={room.error} retry={room.refetch} />}
  </section>;
}
export function registerPageSurfaces(app: PluginAppBuilder) {
  app.slots.navPanel({ id: "tavern", title: "Tavern", path: "tavern", icon: "tavern", component: TavernPage, experimental_sidebar: TavernSidebar, experimental_useBadge: useTavernBadge, experimental_usePageTitle: useTavernPageTitle, headerContent: TavernHeader });
  app.slots.experimental_tab({ ...CLOSING_TAB, title: "Closing time", icon: "Moon", layout: "flush", component: ClosingTimeTab });
  app.slots.experimental_tab({ ...VOICE_TAB, title: "Character voice", icon: "Feather", layout: "flush", component: CharacterVoiceTab });
  app.slots.experimental_tab({ ...CLASS_EDIT_TAB, title: "Edit class", icon: "FilePen", layout: "flush", component: ClassEditTab });
  app.slots.experimental_tab({ ...REPORTS_TAB, title: "Reports", icon: "FileText", layout: "flush", component: ReportsTab });
  app.slots.homepageSection({ id: "tavern", title: "Tavern", component: TavernHomepage });
  app.slots.settingsSection({ id: "settings", component: SettingsPage });
}
