import { experimental_usePluginId, experimental_useRpcQuery, useBbContext, useBbNavigate,
  type ExperimentalTabRegistration, type ExperimentalThreadTabProps, type PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import type { QuestId } from "../../core/ids.ts";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { threadRpc } from "../../core/thread-rpc.ts";
import { HomeStandings, homeQuests } from "../page/home.tsx";
import { PauseControls } from "../page/pause.tsx";
import { Fold, LedgerFold, RulesAndNotes } from "../page/quest-pane.tsx";
import { QuestDecisions, QuestOutcome } from "../page/quest-record.tsx";
import { QuestProgress } from "../page/quest.tsx";
import { WorkFold } from "../page/work.tsx";
import { HeldTag, PageLink, StateMark, StateWord, questPath } from "../page/sidebar.tsx";
import { OpenAsks, useThreadQuest } from "./quest-segment.tsx";
import { QUEST_TAB } from "./tabs.ts";
import { MemberNotes } from "./member-notes.tsx";
import { ViewScope } from "../view-state.ts";

function ReadError({ message, retry }: { message: string; retry: () => unknown }) {
  return <p role="alert">{message} <button type="button" className="btn" onClick={retry}>Retry</button></p>;
}

function WorkerBrief({ threadId }: { threadId: string }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: threadRpc, method: "thread.workerBrief", input: { threadId } });
  if (error) return <ReadError message={error.message} retry={refetch} />;
  return data === undefined ? <p role="status">Loading brief…</p>
    : data ? <p className="tv-thread-brief" data-content>{data}</p> : <p className="m">No brief recorded.</p>;
}


function QuestLedger({ questId }: { questId: QuestId }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.view", input: { questId } });
  return <>
    {data && <><QuestOutcome view={data} /><QuestDecisions questId={questId} /></>}
    <section className="tv-pane tv-pane-content" aria-label="Quest ledger">
    <h2>Ledger</h2>
    {error && <ReadError message={error.message} retry={refetch} />}
    {!data && !error && <p role="status">Loading quest ledger…</p>}
    {data && <>
      <p className="m">{data.prsNeedKeeper > 0 && <>{data.prsNeedKeeper} {data.prsNeedKeeper === 1 ? "PR needs" : "PRs need"} the Keeper · </>}{data.spend.line}</p>
      <Fold title="Plan and progress" count={data.steps.length + data.plan.deliverables.length}>
        <p className="tv-thread-brief" data-content>{data.standing.quest.mandate}</p>
        <QuestProgress {...data} />
      </Fold>
      <RulesAndNotes plan={data.plan} />
      <MemberNotes questId={questId} />
      <WorkFold questId={questId} counts={data.workCounts} keeperThreadId={data.standing.keeper.threadId} />
      <LedgerFold title="Search decisions" questId={questId} count={data.ledgerCount} />
    </>}
    </section>
  </>;
}

function HomeLedger({ questId }: { questId: QuestId }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "needs.list", input: {} });
  const progress = experimental_useRpcQuery({ contract: surfacesRpc, method: "room.view", input: {} });
  const plugin = experimental_usePluginId();
  const quests = homeQuests(data);
  return <section className="tv-pane tv-pane-content" aria-label="Quest standings">
    {error && <ReadError message={error.message} retry={refetch} />}
    {progress.error && <ReadError message={progress.error.message} retry={progress.refetch} />}
    {!data && !error && <p role="status">Loading quest standings…</p>}
    {data && <ViewScope.Provider value={`${plugin}:view:home-tab:${questId}`}>
      <Fold title="Quest standings" count={quests.filter(row => !row.closed).length} initiallyOpen>
        <HomeStandings quests={quests} progress={progress.data} showPlan={false} unavailable={!!error} />
      </Fold>
    </ViewScope.Provider>}
    <MemberNotes questId={questId} />
  </section>;
}

function ThreadLedger({ threadId }: { threadId: string }) {
  const { data, error, refetch } = useThreadQuest(threadId);
  const navigate = useBbNavigate();
  return <div className="tavern tv-thread-ledger tv-page-stack">
    {error && <ReadError message={error.message} retry={refetch} />}
    {data === undefined && !error && <p role="status">Loading Tavern quest…</p>}
    {data === null && <p>This thread is not part of a Tavern quest.</p>}
    {data && <>
      <header className="tv-inline-heading">
        <div>
          <h1>{data.name}</h1>
          <p><StateMark state={data.state} /> <StateWord state={data.state} /> <HeldTag {...data} />
            {data.holderName && <span> · {data.holderName}</span>}
            {data.former && <span className="m"> · Former Keeper, no longer leads</span>}</p>
          {data.takeover && <p className="m">{data.takeover.line}: {data.takeover.reason}</p>}
        </div>
        <div className="tv-inline-actions">
          {data.state !== "Done" && <PauseControls questId={data.questId} unavailable={!!error} />}
          <PageLink className="btn" path={data.job === "home-keeper" ? "home" : questPath(data.questId)}>Open quest page</PageLink>
        </div>
      </header>
      {data.job !== "keeper" && data.job !== "home-keeper" &&
        <section className="tv-pane" aria-label="Worker assignment">
          <p className="tv-inline-heading">Reports to <button type="button" className="btn" onClick={() => navigate.toThread(data.keeper.threadId)}>
            {data.keeper.name}
          </button></p>
          <Fold title="Worker brief" initiallyOpen><WorkerBrief threadId={threadId} /></Fold>
        </section>}
      <OpenAsks context={data} />
      {data.job === "home-keeper" && !data.former ? <HomeLedger questId={data.questId} /> : <QuestLedger key={data.questId} questId={data.questId} />}
    </>}
  </div>;
}

function QuestTab({ threadId }: ExperimentalThreadTabProps) {
  return <ThreadLedger key={threadId} threadId={threadId} />;
}

const title = "Tavern: Show quest ledger";
export const questTab = { ...QUEST_TAB, title: "Quest", icon: "tavern/board-quest", component: QuestTab } satisfies ExperimentalTabRegistration;

export function registerQuestLedgerActions(app: PluginAppBuilder) {
  app.commands.register({
    id: "show-quest-ledger", title, isAvailable: ctx => ctx.threadId !== null,
    run: ctx => { ctx.experimental_panel.openTab({ tab: QUEST_TAB }); },
  });
  app.slots.experimental_threadAction({
    id: "show-quest-ledger", title, icon: "tavern/ledger", group: "tavern",
    useData() {
      const { threadId } = useBbContext();
      return useThreadQuest(threadId ?? "").data ? threadId : null;
    },
    item({ thread, data, experimental_panel }) {
      // The panel controller targets the focused thread, not a background row's thread.
      return thread.id === data ? { label: title, icon: "tavern/ledger",
        run: () => { experimental_panel.openTab({ tab: QUEST_TAB }); },
      } : null;
    },
  });
}
