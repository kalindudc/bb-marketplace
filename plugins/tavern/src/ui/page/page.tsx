import { experimental_useAppPanel, experimental_usePanelTabs, experimental_usePluginId, experimental_useRpcQuery, experimental_useSidebarThreads, useBbNavigate, type PluginAppBuilder, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { WorkingThreads } from "../kit/live-motion.ts";
import type { QuestId } from "../../core/ids.ts";
import { surfacesRpc, type NeedsView } from "../../core/surfaces-rpc.ts";
import { HomeSpace } from "./home.tsx";
import { InsightsPage } from "./insights.tsx";
import { HomeNotice } from "./home-notice.tsx";
import { Room } from "./room.tsx";
import { TavernSettings } from "../settings.tsx";
import { ViewScope, readViewValue, useViewScroll, writeViewValue } from "../view-state.ts";
import { SetupNotice } from "../setup.tsx";
import { GlobalPauseDetail, PauseControls } from "./pause.tsx";
import { QuestSpace } from "./quest.tsx";
import { GoTo, PANEL_PATH, PageLink, PageSidebar, pageRoute, rememberablePath, resolveTavernPath } from "./sidebar.tsx";
import { closeTalkTabs, talkTab } from "./talk-tab.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { useMinute } from "../surface-clock.ts";
import { settingsRpc } from "../../core/settings-rpc.ts";
import "./page.css";

const useNeeds = () => experimental_useRpcQuery({ contract: surfacesRpc, method: "needs.list", input: {} });
const useQuest = (questId: QuestId) => experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.view", input: { questId } });

function Unavailable({ problem, retry }: { problem?: { message: string } | null; retry: () => unknown }) {
  return problem ? <p className="tv-surface-empty" role="alert">{problem.message} <button className="btn" type="button" onClick={retry}>Retry</button></p>
    : <p className="tv-surface-empty" role="status">Loading Tavern…</p>;
}

function Quest({ questId, ask, ledger, ledgerAnchor, action, needs }: {
  questId: QuestId; ask?: string; ledger?: boolean; ledgerAnchor?: string; action?: "Replace Keeper" | "Drop"; needs?: NeedsView;
}) {
  const query = useQuest(questId);
  if (!query.data) return <Unavailable problem={query.error} retry={query.refetch} />;
  if (query.data.standing.quest.kind === "home") return <Home needs={needs} ask={ask} />;
  return <>
    {query.error && <Unavailable problem={query.error} retry={query.refetch} />}
    <QuestSpace view={query.data} ask={ask} ledger={ledger} ledgerAnchor={ledgerAnchor} action={action} unavailable={!!query.error} motionReady={!query.isFetching && !query.error} />
  </>;
}

function Home({ needs, ask, goal, intakeId, start }: { needs?: NeedsView; ask?: string; goal?: boolean; intakeId?: string; start?: boolean }) {
  const progress = experimental_useRpcQuery({ contract: surfacesRpc, method: "room.view", input: {} });
  const query = experimental_useRpcQuery({ contract: surfacesRpc, method: "home.view", input: { ...(intakeId && { intakeId }) } });
  if (!query.data) return <Unavailable problem={query.error} retry={query.refetch} />;
  return <>
    {query.error && <Unavailable problem={query.error} retry={query.refetch} />}
    {progress.error && <Unavailable problem={progress.error} retry={progress.refetch} />}
    <HomeSpace view={query.data} needs={needs} progress={progress.data} ask={ask} goal={goal} intakeId={intakeId} start={start} unavailable={!!query.error}
      motionReady={!query.isFetching && !query.error} standingsReady={!progress.isFetching && !progress.error && !!progress.data} />
  </>;
}

function CommonRoom({ view, unavailable, ask, archive, motionReady }: {
  view: NeedsView; unavailable: boolean; ask?: string; archive?: boolean; motionReady: boolean;
}) {
  const progress = experimental_useRpcQuery({ contract: surfacesRpc, method: "room.view", input: {} });
  const day = new Date(useMinute());
  const start = day.setHours(0, 0, 0, 0);
  const end = day.setDate(day.getDate() + 1);
  const tally = experimental_useRpcQuery({ contract: surfacesRpc, method: "room.tally", input: { start, end },
    enabled: !archive && !unavailable && view.count === 0 });
  return <>
    {progress.error && <Unavailable problem={progress.error} retry={progress.refetch} />}
    <Room view={view} progress={progress.data ?? []} unavailable={unavailable} ask={ask} archive={archive} tally={tally.error ? undefined : tally.data}
      motionReady={motionReady} progressReady={!progress.isFetching && !progress.error && !!progress.data} />
  </>;
}

function useTavernPath(subPath: string, needs?: NeedsView) {
  const plugin = experimental_usePluginId();
  return resolveTavernPath(subPath, readViewValue(`${plugin}:view`, "page", "room"), needs?.standings);
}

function TavernPage({ subPath }: PluginNavPanelProps) {
  const query = useNeeds();
  const { threads } = experimental_useSidebarThreads();
  const working = useMemo(() => new Set(threads.filter(row => row.runtimeStatus === "active" && !row.hasPendingInteraction).map(row => row.id)), [threads]);
  const path = useTavernPath(subPath, query.data);
  const route = pageRoute(path);
  const main = useRef<HTMLElement>(null);
  const activeQuest = route?.kind === "quest" ? route.questId
    : route?.kind === "home" ? query.data?.standings.find(row => row.quest.kind === "home")?.quest.questId : undefined;
  const plugin = experimental_usePluginId();
  const navigate = useBbNavigate();
  const scope = `${plugin}:view:${route?.kind === "quest" ? route.questId : (route?.kind ?? "room")}`;
  const previousScope = useRef(scope);
  const ready = !!query.data || !!subPath && route?.kind !== "quest";
  useEffect(() => {
    if (!ready || !route) return;
    if (subPath !== path) navigate.toPluginPanel(PANEL_PATH, { subPath: path, replace: true });
    writeViewValue(`${plugin}:view`, "page", rememberablePath(path));
  }, [ready, path, subPath, plugin, navigate, route?.kind]);
  const panel = experimental_useAppPanel();
  const { tabs } = experimental_usePanelTabs();
  useLayoutEffect(() => {
    if (!ready) return;
    if (activeQuest || (route?.kind !== "home" && previousScope.current !== scope)) closeTalkTabs(panel, plugin, activeQuest, tabs);
    previousScope.current = scope;
  }, [activeQuest, scope, panel, plugin, tabs, ready, route?.kind]);
  const routedControl = !!(route && (("ask" in route && route.ask) || ("goal" in route && route.goal) ||
    ("intakeId" in route && route.intakeId) || ("ledgerAnchor" in route && route.ledgerAnchor) || ("action" in route && route.action) ||
    ("section" in route && route.section)));
  const userScroll = useViewScroll(main, scope, ready, routedControl);
  useEffect(() => { if (!routedControl) main.current?.focus({ preventScroll: true }); }, [path, routedControl]);
  return <main className="tavern tv-surface" aria-label="Tavern" ref={main} tabIndex={-1}
    onScroll={event => { if (event.target === event.currentTarget) userScroll(event.currentTarget.scrollTop); }}>
    <WorkingThreads.Provider value={working}><ViewScope.Provider value={scope}><div key={scope} className="tv-surface-body">
      <GlobalPauseDetail />
      <div className="tv-mobile-navigation">
        <GoTo needs={query.data} route={path} />
        {route?.kind === "room" && query.data && <a className="btn ghost" href="#tv-room-since">Since you looked</a>}
      </div>
      {!ready ? <Unavailable problem={query.error} retry={query.refetch} />
        : route?.kind === "quest" ? <Quest key={route.questId} needs={query.data} {...route} />
        : route?.kind === "home" ? <Home key={path} needs={query.data} {...route} />
        : route?.kind === "insights" ? <InsightsPage />
        : route?.kind === "settings" ? <TavernSettings key={route.section} section={route.section} />
        : route?.kind === "room" || route?.kind === "done" ? <>
          {route.kind === "room" && !route.ask && <>
            {query.data && !query.error && <HomeNotice home={query.data.standings.find(row => row.quest.kind === "home")} />}
            <SetupNotice />
          </>}
          {(!query.data || query.error) && <Unavailable problem={query.error} retry={query.refetch} />}
          {query.data && <CommonRoom key={path} view={query.data} unavailable={!!query.error} motionReady={!query.isFetching && !query.error}
            ask={route.kind === "room" ? route.ask : undefined} archive={route.kind === "done"} />}
        </> : <p className="tv-surface-empty">This Tavern page does not exist. <PageLink path="room">Back to the common room</PageLink></p>}
    </div></ViewScope.Provider></WorkingThreads.Provider>
  </main>;
}

function Sidebar({ subPath }: PluginNavPanelProps) {
  const { data } = useNeeds();
  const plugin = experimental_usePluginId();
  const path = useTavernPath(subPath, data);
  const progress = experimental_useRpcQuery({ contract: surfacesRpc, method: "room.view", input: {} });
  const settings = experimental_useRpcQuery({ contract: settingsRpc, method: "settings.list", input: {} });
  const recent = settings.data?.find(row => row.key === "intakeItemsShown")?.value;
  return <ViewScope.Provider value={`${plugin}:view:sidebar`}><PageSidebar route={path} needs={data} progress={progress.data}
    recent={typeof recent === "number" ? recent : undefined} /></ViewScope.Provider>;
}

function useBadge() {
  const { data } = useNeeds();
  return data && data.count > 0 ? {
    count: data.count, tone: "critical" as const, label: `${data.count} need you${data.paused ? ", paused" : ""}`,
  } : data?.paused ? { label: "Tavern paused" } : null;
}

function useTitle({ subPath }: PluginNavPanelProps) {
  const { data } = useNeeds();
  const route = pageRoute(useTavernPath(subPath, data));
  const row = route?.kind === "quest" ? data?.standings.find(row => row.quest.questId === route.questId) : undefined;
  return { title: route?.kind === "home" || row?.quest.kind === "home" ? "Home Keeper"
    : route?.kind === "quest" ? row?.label ?? row?.quest.name ?? "Quest" : route?.kind === "done" ? "Ended quests"
      : route?.kind === "insights" ? "Insights" : route?.kind === "settings" ? "Tavern settings" : "Common room" };
}

function PageActions() {
  return <div className="tavern tv-header-action">
    <PauseControls />
    <PageLink className="btn" path="home/goal"><Glyph name="plus" size={12} /><span className="tv-btn-label">New quest</span></PageLink>
  </div>;
}

export function registerPages(app: PluginAppBuilder) {
  if (!app.slots.navPanel) return;
  app.slots.navPanel({
    id: PANEL_PATH, path: PANEL_PATH, icon: "tavern", title: "Tavern", component: TavernPage,
    experimental_sidebar: Sidebar, experimental_useBadge: useBadge, experimental_usePageTitle: useTitle, headerContent: PageActions,
  });
  app.slots.experimental_tab(talkTab);
}
