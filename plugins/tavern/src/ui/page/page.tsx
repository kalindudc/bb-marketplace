import { experimental_useRpcQuery, type PluginAppBuilder, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import type { QuestId } from "../../core/ids.ts";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { NeedsPage } from "./needs.tsx";
import { QuestSpace } from "./quest.tsx";
import { GoTo, PANEL_PATH, PageLink, PageSidebar, questRoute } from "./sidebar.tsx";
import { talkTab } from "./talk-tab.tsx";
import "./page.css";

const useNeeds = () => experimental_useRpcQuery({ contract: surfacesRpc, method: "needs.list", input: {} });
const useQuest = (questId: QuestId) => experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.view", input: { questId } });

function Unavailable({ problem, retry }: { problem?: { message: string } | null; retry: () => unknown }) {
  return problem ? <p className="tv-surface-empty" role="alert">{problem.message} <button className="btn" type="button" onClick={retry}>Retry</button></p>
    : <p className="tv-surface-empty" role="status">Loading Tavern…</p>;
}

function Quest({ questId, ask }: { questId: QuestId; ask?: string }) {
  const query = useQuest(questId);
  if (!query.data) return <Unavailable problem={query.error} retry={query.refetch} />;
  return <>
    {query.error && <Unavailable problem={query.error} retry={query.refetch} />}
    <QuestSpace view={query.data} ask={ask} unavailable={!!query.error} />
  </>;
}

function TavernPage({ subPath }: PluginNavPanelProps) {
  const query = useNeeds();
  const route = questRoute(subPath);
  return <main className="tavern tv-surface">
    <div className="tv-surface-body">
      <GoTo needs={query.data} route={subPath} />
      {route ? <Quest key={route.questId} {...route} /> : !subPath || subPath === "needs" ? <>
        {(!query.data || query.error) && <Unavailable problem={query.error} retry={query.refetch} />}
        {query.data && <NeedsPage view={query.data} unavailable={!!query.error} />}
      </> : <p className="tv-surface-empty">This Tavern page does not exist. <PageLink path="">Back to Needs you</PageLink></p>}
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
  } : null;
}

function useTitle({ subPath }: PluginNavPanelProps) {
  const { data } = useNeeds();
  const route = questRoute(subPath);
  const quest = route && data?.standings.find(row => row.quest.questId === route.questId)?.quest;
  return { title: quest?.kind === "home" ? "Home Keeper" : route ? quest?.title ?? "Quest" : "Needs you" };
}

export function registerPages(app: PluginAppBuilder) {
  if (!app.slots.navPanel) return;
  app.slots.navPanel({
    id: PANEL_PATH, path: PANEL_PATH, icon: "tavern", title: "Tavern", component: TavernPage,
    experimental_sidebar: Sidebar, experimental_useBadge: useBadge, experimental_usePageTitle: useTitle,
  });
  app.slots.experimental_tab(talkTab);
}
