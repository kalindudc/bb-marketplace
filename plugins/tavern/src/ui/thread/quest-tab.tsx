import { experimental_usePanelTabs, experimental_usePluginId, experimental_useRpcQuery, experimental_useSidebarThreads,
  useBbContext, useBbNavigate, type ExperimentalTabRegistration, type ExperimentalThreadTabProps, type PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { useId, useMemo, type ReactNode } from "react";
import type { QuestId } from "../../core/ids.ts";
import { STATE_MARK } from "../../core/marks.ts";
import { isEnded } from "../../core/standing.ts";
import { plainWords } from "../../core/plain-words.ts";
import { surfacesRpc, type QuestView } from "../../core/surfaces-rpc.ts";
import { threadRpc } from "../../core/thread-rpc.ts";
import { HomeStandings, homeQuests } from "../page/home.tsx";
import { PauseControls } from "../page/pause.tsx";
import { ClassIcon } from "../kit/class-icon.tsx";
import { QuestCrest } from "../kit/crest.tsx";
import { ExpandsMark, Glyph, type GlyphName } from "../kit/glyphs.tsx";
import { WorkingThreads } from "../kit/live-motion.ts";
import { Fold, LedgerFold, PlanNotes, WorkerRows } from "../page/quest-pane.tsx";
import { DoneWhen, KeeperChange, QuestDecisions, QuestOutcome } from "../page/quest-record.tsx";
import { QuestProgress } from "../page/quest.tsx";
import { Trail, trailParts } from "../page/trail.tsx";
import { WorkItems } from "../page/work.tsx";
import { HeldTag, PageLink, StateMark, StateWord, questPath } from "../page/sidebar.tsx";
import { OpenAsks, OpenAsksContent, useOpenAsks, useThreadQuest } from "./quest-segment.tsx";
import { QUEST_TAB } from "./tabs.ts";
import { MemberNotes, MemberNotesContent, useMemberNotes } from "./member-notes.tsx";
import { StatusLine } from "../status-line.tsx";
import { useMinute } from "../surface-clock.ts";
import { useViewValue, ViewScope } from "../view-state.ts";
import { WorkerOwnRecord } from "./worker-record.tsx";

function ReadError({ message, retry }: { message: string; retry: () => unknown }) {
  return <p role="alert">{message} <button type="button" className="btn" onClick={retry}>Retry</button></p>;
}

function WorkerRecordContent({ threadId, keeper }: { threadId: string; keeper: { name: string; threadId: string } }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: threadRpc, method: "thread.workerRecord", input: { threadId } });
  const navigate = useBbNavigate();
  if (error) return <ReadError message={error.message} retry={refetch} />;
  return data === undefined ? <p role="status">Loading worker record…</p>
    : data ? <WorkerOwnRecord record={data} keeper={keeper.name} openKeeper={() => navigate.toThread(keeper.threadId)} /> : <p className="m">Worker record not available.</p>;
}


function WorkersContent({ questId, live }: { questId: QuestId; live: boolean }) {
  const { data, error, isFetching, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.details", input: { questId } });
  if (error) return <ReadError message={error.message} retry={refetch} />;
  return data ? <WorkerRows workers={data.workers} live={live && !isFetching} /> : <p role="status">Loading workers…</p>;
}

type Context = NonNullable<ReturnType<typeof useThreadQuest>["data"]>;
type LedgerItem = { key: string; title: string; glyph: GlyphName; count?: number; detail?: string; tone?: "attention" | "success"; body: ReactNode };
const emptyList = new Intl.ListFormat(undefined, { type: "disjunction" });

function RecordList({ items }: { items: { id: string; text: string }[] }) {
  return <ul className="tv-records">{items.map(({ id, text }) => <li key={id} data-content>{plainWords(text)}</li>)}</ul>;
}

function QuestLedger({ context, threadId, visible }: { context: Context; threadId: string; visible: boolean }) {
  const { questId } = context;
  const { data, error, isFetching, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.view", input: { questId } });
  const { threads } = experimental_useSidebarThreads();
  const working = useMemo(() => new Set(threads.filter(row => row.runtimeStatus === "active" && !row.hasPendingInteraction).map(row => row.id)), [threads]);
  const asks = useOpenAsks(context);
  const notes = useMemberNotes(questId);
  const id = useId();
  const [stored, setStored] = useViewValue<string>("ledger-folds", "");
  const opened = new Set(stored.split(" ").filter(Boolean));
  const bodyId = (key: string) => `${id}-${key}`;
  const controlId = (key: string) => `${bodyId(key)}-${key === "asks" ? "heading" : "button"}`;
  const setOpen = (key: string, open: boolean) => {
    if (open) opened.add(key); else opened.delete(key);
    setStored([...opened].join(" "));
  };
  const show = (key: string) => {
    if (key !== "asks") setOpen(key, true);
    document.getElementById(controlId(key))?.focus();
  };
  const openAsks = <OpenAsksContent key="asks" context={context} asks={asks} id={bodyId("asks")} hideEmpty={!!data} />;
  if (!data) return <>{openAsks}{error
    ? <ReadError message={error.message} retry={refetch} /> : <p role="status">Loading quest ledger…</p>}</>;

  const live = visible && !isFetching && !error;
  const surface = `thread:${threadId}`;
  // Remembered folds stay open, but cues must not catch up on changes from a hidden tab.
  const visibilityKey = visible ? "visible" : "hidden";
  const { plan, steps, progress, spend, outcome, workSummary: { openPrs, mergedPrs, deploys } } = data;
  const { counts } = trailParts(steps, false);
  const stepsLine = `${counts.verified} verified, ${counts.claimed} claimed, ${counts.open + counts.doing + counts.blocked} to do`;
  const workLine = `${openPrs} open ${openPrs === 1 ? "PR" : "PRs"}, ${mergedPrs} merged, ${deploys} ${deploys === 1 ? "deploy" : "deploys"}`;
  const needsKeeper = data.prsNeedKeeper > 0;
  const workDetail = needsKeeper ? `${data.prsNeedKeeper} ${data.prsNeedKeeper === 1 ? "PR needs" : "PRs need"} the Keeper` : undefined;
  const criteria = outcome && outcome.kind !== "latest" ? outcome.criteria : plan.doneWhen;
  const backed = new Set(progress?.doneWhen.filter(row => row.backing !== null).map(row => row.id));
  const recheck = progress?.doneWhen.some(({ backing }) => backing?.kind === "verdict" && backing.currentHead);
  const met = outcome && outcome.kind !== "latest" ? outcome.criteria.filter(row => row.met).length
    : plan.doneWhen.filter(row => backed.has(row.id)).length;
  const asksCount = asks.decisions.data ? asks.open.length : null;
  const asksLine = asks.decisions.error ? "Could not refresh" : asksCount ?? "Checking…";
  const spendLine = spend.line.replace(/^Spend: /, "");
  const budget = spend.cap && spend.usd !== null ? { max: spend.cap, value: Math.min(spend.cap, spend.usd) } : null;
  const options: LedgerItem[] = [
    { key: "spend", title: "Spend", glyph: "ledger", tone: spend.held ? "attention" : undefined, body: <p>{spendLine}</p> },
    { key: "plan", title: "Plan and progress", glyph: "journal", count: steps.length + plan.deliverables.length + (progress?.workers.length ?? 0),
      body: <><p className="tv-thread-brief" data-content>{data.standing.quest.mandate}</p>
        <WorkingThreads.Provider value={working}><Trail key={visibilityKey} steps={steps} hasAsk={!!asksCount} live={live} surface={surface}
          motionKey={questId} keeperThreadId={data.standing.keeper.threadId} paused={data.standing.paused || data.standing.closed} /></WorkingThreads.Provider>
        <QuestProgress {...data} plain /></> },
    { key: "workers", title: "Workers", glyph: "standing", count: progress?.workers.length ?? 0, body: <WorkersContent questId={questId} live={live} /> },
    { key: "criteria", title: "Done when", glyph: "verified", count: criteria.length,
      tone: recheck ? "attention" : criteria.length > 0 && met === criteria.length ? "success" : undefined, body: <DoneWhen {...data} /> },
    { key: "rules", title: "Rules", glyph: "pin", count: plan.rules.length, body: <RecordList items={plan.rules} /> },
    { key: "plan-notes", title: "Plan notes", glyph: "report", count: plan.notes.length, body: <PlanNotes items={plan.notes} /> },
    { key: "notes", title: "Notes", glyph: "book", count: notes.error ? undefined : notes.data?.notes.length, body: <MemberNotesContent {...notes} /> },
    { key: "work", title: "Work", glyph: "board-quest", count: data.workCounts.reduce((sum, row) => sum + row.count, 0),
      tone: needsKeeper ? "attention" : undefined, detail: workDetail,
      body: <WorkItems questId={questId} keeperThreadId={data.standing.keeper.threadId} plain /> },
    { key: "history", title: "Decision history", glyph: "decided", count: data.ledgerCount,
      body: <><QuestDecisions questId={questId} /><LedgerFold title="Search decisions" questId={questId} count={data.ledgerCount} /></> },
  ];
  const empty = options.filter(({ key, count }) => key !== "plan" && count === 0);
  const emptyLabels = empty.map(({ key, title }) => key === "criteria" ? "completion checks" : title.toLowerCase());
  const emptyTitle = `No ${emptyList.format(emptyLabels)} yet`;
  const sections = options.filter(section => !empty.includes(section));
  if (empty.length) sections.push({ key: "empty", title: empty.length === options.length - 2 ? "Nothing else recorded yet" : emptyTitle,
    glyph: "list", body: <p className="m">{emptyTitle}.</p> });
  const chips = [
    { key: "spend", title: "Spend", value: spendLine, glyph: "ledger", tone: spend.held ? "attention" : undefined },
    { key: "criteria", title: "Done when", value: recheck ? "Re-check needed" : `${met} of ${criteria.length} met`,
      glyph: "verified", tone: recheck ? "attention" : met > 0 ? "success" : undefined },
    { key: "plan", title: "Steps", value: stepsLine, glyph: "journal", tone: undefined },
    { key: "work", title: "Work", value: workLine, glyph: "board-quest", tone: needsKeeper ? "attention" : undefined },
  ] as const;
  return <>
    <ul className="tv-ledger-summary" aria-label="Quest summary" role="list">
      {chips.map(({ key, glyph, title, value, tone }) => {
        const target = empty.some(section => section.key === key) ? "empty" : key;
        return <li key={key}><button className={`tv-ledger-chip${tone ? ` tv-ledger-${tone}` : ""}`} type="button"
          aria-controls={bodyId(target)} aria-expanded={opened.has(target)}
          aria-label={`${title}: ${value}`} onClick={() => show(target)}>
          <span className="tv-ledger-chip-title"><Glyph name={glyph} />{title}</span>
          <span className="tv-ledger-chip-value num">{value}</span>
          {key === "spend" && budget && <meter {...budget} aria-hidden="true" />}
        </button></li>;
      })}
    </ul>
    <div className="tv-ledger-asks">
      {asksCount === 0 ? <p className="m"><Glyph name="ask" />No open asks</p>
        : <button className={`tv-ledger-chip${asksCount ? " tv-ledger-attention" : ""}`} type="button"
          aria-controls={bodyId("asks")} aria-label={`Open asks: ${asksLine}`} onClick={() => show("asks")}>
          <span className="tv-ledger-chip-title"><Glyph name="ask" />Open asks</span>
          <span className="tv-ledger-chip-value num">{asksLine}</span>
        </button>}
    </div>
    {openAsks}
    <QuestOutcome key={visibilityKey} view={data} showCriteria={false} live={live} surface={surface} />
    <section className="tv-pane tv-pane-content tv-ledger-card" aria-label="Quest ledger">
      <h2><Glyph name="ledger" size={16} />Ledger</h2>
      {error && <ReadError message={error.message} retry={refetch} />}
      {sections.map(({ key, title, glyph, count, detail, tone, body }) => {
        const open = opened.has(key);
        return <div key={key} className="tv-ledger-section">
          <h3><button type="button" id={controlId(key)} className="tv-ledger-fold" aria-controls={bodyId(key)} aria-expanded={open}
            aria-label={[title, count || undefined, detail].filter(Boolean).join(", ")} onClick={() => setOpen(key, !open)}>
            <Glyph name={glyph} /><span>{title}{detail && <small>{detail}</small>}</span>
            {!!count && <span className={`tv-ledger-count num${tone ? ` tv-ledger-${tone}` : ""}`}>{count}</span>}
            <ExpandsMark open={open} />
          </button></h3>
          <div id={bodyId(key)} hidden={!open} className={`tv-ledger-body${key === "spend" ? " tv-ledger-body-plain" : ""}`}>{open && body}</div>
        </div>;
      })}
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
  const now = useMinute();
  const { data, error, refetch, isFetching } = useThreadQuest(threadId);
  const plugin = experimental_usePluginId();
  const { open, selectedKey, tabs } = experimental_usePanelTabs();
  const visible = open && tabs.some(tab => tab.key === selectedKey && tab.detail.kind === "plugin"
    && tab.detail.pluginId === plugin && tab.detail.tab.id === QUEST_TAB.id && tab.detail.tab.context.kind === "thread");
  const worker = data && data.job !== "keeper" && data.job !== "home-keeper";
  const Heading = worker ? "h2" : "h1";
  const heading = data && <header className="tv-ledger-heading">
        <div className="tv-title-row">
          <Heading className="tv-crest-label"><QuestCrest {...data} size={28} change={{ surface: `thread:${threadId}`,
            state: JSON.stringify([data.state, data.openAsks, data.keeperActive, data.steps.filter(step => step.status === "verified").length]),
            ready: visible && !isFetching && !error }} /><span>{data.name}</span></Heading>
          <div className="tv-title-actions">
            {!isEnded(data.state) && <PauseControls questId={data.questId} unavailable={!!error} compact />}
            <PageLink className="btn ghost" path={data.job === "home-keeper" ? "home" : questPath(data.questId)}>
              <Glyph name="external" size={12} />{data.job === "home-keeper" ? "Open home" : "Open quest"}
            </PageLink>
          </div>
        </div>
        <p className="tv-ledger-identity">
          <span className={`tv-ledger-standing tv-ledger-${STATE_MARK[data.state].color}`}><StateMark state={data.state} /> <StateWord {...data} /></span>
          <HeldTag {...data} />
          <span className="tv-ledger-keeper"><ClassIcon job={data.kind === "home" ? "home-keeper" : "keeper"} size={16} />{data.keeper.name}</span>
        </p>
        {!worker && <StatusLine update={data.update} scope={threadId} />}
        {data.former && <p className="m">{data.holderName} no longer leads this quest.</p>}
        <KeeperChange change={data.takeover} now={now} />
      </header>;
  return <div className="tavern tv-thread-ledger tv-page-stack">
    {error && <ReadError message={error.message} retry={refetch} />}
    {data === undefined && !error && <p role="status">Loading Tavern quest…</p>}
    {data === null && <p>This thread is not part of a Tavern quest.</p>}
    {data && (worker ? <ViewScope.Provider value={`${plugin}:view:worker-tab:${threadId}`}>
      <WorkerRecordContent threadId={threadId} keeper={data.keeper} />
      <Fold title="Quest ledger">{heading}<QuestLedger context={data} threadId={threadId} visible={visible} /></Fold>
    </ViewScope.Provider> : <>
      {heading}
      {data.job === "home-keeper" && !data.former ? <><OpenAsks context={data} /><HomeLedger questId={data.questId} /></>
        : <ViewScope.Provider key={data.questId} value={`${plugin}:view:quest-tab:${data.questId}`}><QuestLedger context={data} threadId={threadId} visible={visible} /></ViewScope.Provider>}
    </>)}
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
