import { experimental_useAppPanel, experimental_usePanelTabs, experimental_usePluginId, experimental_useRpcQuery, type PluginAppBuilder, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { QuestId } from "../../core/ids.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { surfacesRpc, type NeedsView } from "../../core/surfaces-rpc.ts";
import { HomeSpace } from "./home.tsx";
import { Room } from "./room.tsx";
import { SetupNotice } from "../setup.tsx";
import { GlobalPauseDetail, PauseControls } from "./pause.tsx";
import { QuestSpace } from "./quest.tsx";
import { GoTo, PANEL_PATH, PageLink, PageSidebar, pageRoute } from "./sidebar.tsx";
import { closeTalkTabs, talkTab } from "./talk-tab.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import "./page.css";

const useNeeds = () => experimental_useRpcQuery({ contract: surfacesRpc, method: "needs.list", input: {} });
const useQuest = (questId: QuestId) => experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.view", input: { questId } });

function Unavailable({ problem, retry }: { problem?: { message: string } | null; retry: () => unknown }) {
  return problem ? <p className="tv-surface-empty" role="alert">{problem.message} <button className="btn" type="button" onClick={retry}>Retry</button></p>
    : <p className="tv-surface-empty" role="status">Loading Tavern…</p>;
}

function Quest({ questId, ask, ledger, ledgerQuery, needs }: {
  questId: QuestId; ask?: string; ledger?: boolean; ledgerQuery?: string; needs?: NeedsView;
}) {
  const query = useQuest(questId);
  if (!query.data) return <Unavailable problem={query.error} retry={query.refetch} />;
  if (query.data.standing.quest.kind === "home") return <Home needs={needs} ask={ask} />;
  return <>
    {query.error && <Unavailable problem={query.error} retry={query.refetch} />}
    <QuestSpace view={query.data} ask={ask} ledger={ledger} ledgerQuery={ledgerQuery} unavailable={!!query.error} />
  </>;
}

function Home({ needs, ask, goal, intakeId }: { needs?: NeedsView; ask?: string; goal?: boolean; intakeId?: string }) {
  const progress = experimental_useRpcQuery({ contract: surfacesRpc, method: "room.view", input: {} });
  const [offset, setOffset] = useState(0);
  const query = experimental_useRpcQuery({ contract: surfacesRpc, method: "home.view", input: { offset, ...(intakeId && { intakeId }) } });
  if (!query.data) return <Unavailable problem={query.error} retry={query.refetch} />;
  const next = query.data.next;
  return <>
    {query.error && <Unavailable problem={query.error} retry={query.refetch} />}
    <HomeSpace view={query.data} needs={needs} progress={progress.data} ask={ask} goal={goal} intakeId={intakeId} unavailable={!!query.error}
      previous={offset > 0 ? () => setOffset(Math.max(0, offset - LEDGER_PAGE_SIZE)) : undefined}
      next={next !== null ? () => setOffset(next) : undefined} />
  </>;
}

function CommonRoom({ view, unavailable, ask }: { view: NeedsView; unavailable: boolean; ask?: string }) {
  const progress = experimental_useRpcQuery({ contract: surfacesRpc, method: "room.view", input: {} });
  return <>
    {progress.error && <Unavailable problem={progress.error} retry={progress.refetch} />}
    <Room view={view} progress={progress.data ?? []} unavailable={unavailable} ask={ask} />
  </>;
}

function TavernPage({ subPath }: PluginNavPanelProps) {
  const query = useNeeds();
  const route = pageRoute(subPath);
  const main = useRef<HTMLElement>(null);
  const activeQuest = route?.kind === "quest" ? route.questId : undefined;
  const scope = activeQuest ?? route?.kind;
  const previousScope = useRef(scope);
  const panel = experimental_useAppPanel();
  const { tabs } = experimental_usePanelTabs();
  const plugin = experimental_usePluginId();
  useLayoutEffect(() => {
    if (activeQuest || previousScope.current !== scope) closeTalkTabs(panel, plugin, activeQuest, tabs);
    previousScope.current = scope;
  }, [activeQuest, scope, panel, plugin, tabs]);
  const routedControl = !!(route && (("ask" in route && route.ask) || ("goal" in route && route.goal) ||
    ("intakeId" in route && route.intakeId) || ("ledgerQuery" in route && route.ledgerQuery)));
  useEffect(() => { if (!routedControl) main.current?.focus(); }, [subPath, routedControl]);
  return <main className="tavern tv-surface" aria-label="Tavern" ref={main} tabIndex={-1}>
    <div className="tv-surface-body">
      <GlobalPauseDetail />
      <div className="tv-mobile-navigation">
        <GoTo needs={query.data} route={subPath} />
        {route?.kind === "room" && query.data && <a className="btn ghost" href="#tv-room-since">Since you looked</a>}
      </div>
      {route?.kind === "quest" ? <Quest key={route.questId} needs={query.data} {...route} />
        : route?.kind === "home" ? <Home key={subPath} needs={query.data} {...route} />
        : route?.kind === "room" ? <>
          {!route.ask && <SetupNotice />}
          {(!query.data || query.error) && <Unavailable problem={query.error} retry={query.refetch} />}
          {query.data && <CommonRoom key={route.ask} view={query.data} unavailable={!!query.error} ask={route.ask} />}
        </> : <p className="tv-surface-empty">This Tavern page does not exist. <PageLink path="">Back to the common room</PageLink></p>}
    </div>
  </main>;
}

function Sidebar({ subPath }: PluginNavPanelProps) {
  return <PageSidebar route={subPath} needs={useNeeds().data} />;
}

function useBadge() {
  const { data } = useNeeds();
  return data && data.count > 0 ? {
    count: data.count, tone: "critical" as const, label: `${data.count} need you${data.paused ? ", paused" : ""}`,
  } : data?.paused ? { label: "Tavern paused" } : null;
}

function useTitle({ subPath }: PluginNavPanelProps) {
  const { data } = useNeeds();
  const route = pageRoute(subPath);
  const quest = route?.kind === "quest" ? data?.standings.find(row => row.quest.questId === route.questId)?.quest : undefined;
  return { title: route?.kind === "home" || quest?.kind === "home" ? "Home Keeper"
    : route?.kind === "quest" ? quest?.name ?? "Quest" : "Common room" };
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
