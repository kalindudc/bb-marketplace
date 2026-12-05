import { experimental_useRpcQuery, useBbContext, useBbNavigate,
  type ExperimentalTabRegistration, type ExperimentalThreadTabProps, type PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import type { QuestId } from "../../core/ids.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { threadRpc } from "../../core/thread-rpc.ts";
import { HomeStandings, homeQuests } from "../page/home.tsx";
import { PauseControls } from "../page/pause.tsx";
import { Fold, LedgerFold, RulesAndNotes } from "../page/quest-pane.tsx";
import { DoneWhen, QuestProgress } from "../page/quest.tsx";
import { HeldTag, PageLink, StateMark, StateWord, questPath } from "../page/sidebar.tsx";
import { OpenAsks, useThreadQuest } from "./quest-segment.tsx";
import { QUEST_TAB } from "./tabs.ts";

function ReadError({ message, retry }: { message: string; retry: () => unknown }) {
  return <p role="alert">{message} <button type="button" className="btn" onClick={retry}>Retry</button></p>;
}

function WorkerBrief({ threadId }: { threadId: string }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: threadRpc, method: "thread.workerBrief", input: { threadId } });
  if (error) return <ReadError message={error.message} retry={refetch} />;
  return data === undefined ? <p role="status">Loading brief…</p>
    : data ? <p className="tv-thread-brief" data-content>{data}</p> : <p className="m">No brief recorded.</p>;
}

function WorkItems({ questId }: { questId: QuestId }) {
  const [offset, setOffset] = useState(0);
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.work", input: { questId, offset } });
  if (error) return <ReadError message={error.message} retry={refetch} />;
  if (!data) return <p role="status">Loading work items…</p>;
  return <>
    {!data.items.length && <p className="m">No work items on this page.</p>}
    <ul className="tv-records">{data.items.map(({ id, title, track, state }) => <li key={id}>
      <strong data-content>{title}</strong><span className="m" data-content>{track} · {state.replaceAll("-", " ")}</span>
    </li>)}</ul>
    <div className="tv-inline-actions">
      {offset > 0 && <button type="button" className="btn" onClick={() => setOffset(Math.max(0, offset - LEDGER_PAGE_SIZE))}>Previous items</button>}
      {data.nextOffset !== null && <button type="button" className="btn" onClick={() => setOffset(data.nextOffset!)}>More items</button>}
    </div>
  </>;
}

function QuestLedger({ questId }: { questId: QuestId }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.view", input: { questId } });
  return <section className="tv-pane tv-pane-content" aria-label="Quest ledger">
    <h2>Ledger</h2>
    {error && <ReadError message={error.message} retry={refetch} />}
    {!data && !error && <p role="status">Loading quest ledger…</p>}
    {data && <>
      <p className="m">{data.spend.line}</p>
      <Fold title="Plan and progress" count={data.steps.length + data.plan.deliverables.length}>
        <p className="tv-thread-brief" data-content>{data.standing.quest.mandate}</p>
        <QuestProgress {...data} />
      </Fold>
      <Fold title="Done when" count={data.plan.doneWhen.length}><div className="tv-done-when"><DoneWhen {...data} /></div></Fold>
      <RulesAndNotes plan={data.plan} />
      <Fold title="Work items" count={data.workCount}>
        {data.workCount ? <WorkItems questId={questId} /> : <p className="m">No work items yet.</p>}
      </Fold>
      <LedgerFold title="Decision history" questId={questId} count={data.ledgerCount} />
    </>}
  </section>;
}

function HomeLedger() {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "needs.list", input: {} });
  const quests = homeQuests(data);
  return <section className="tv-pane tv-pane-content" aria-label="Quest standings">
    {error && <ReadError message={error.message} retry={refetch} />}
    {!data && !error && <p role="status">Loading quest standings…</p>}
    {data && <Fold title="Quest standings" count={quests.length} initiallyOpen>
      <HomeStandings quests={quests} unavailable={!!error} />
    </Fold>}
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
      {data.job === "home-keeper" && !data.former ? <HomeLedger /> : <QuestLedger key={data.questId} questId={data.questId} />}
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
