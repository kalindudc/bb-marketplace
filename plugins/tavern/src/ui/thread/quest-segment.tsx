import { experimental_useAppPanel, experimental_useRpcQuery, type ExperimentalThreadContextSegmentInput, type ExperimentalThreadContextSegmentProps } from "@get-bb/plugin-sdk/app";
import { STATE_MARK } from "../../core/marks.ts";
import { isEnded } from "../../core/standing.ts";
import { threadRpc, type ThreadContext } from "../../core/thread-rpc.ts";
import { useRetainedAsks } from "../retained-asks.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { QuestCrest } from "../kit/crest.tsx";
import { HeldTag, PageLink, questPath, StateMark, StateWord } from "../page/sidebar.tsx";
import { Trail, heldStepNumber } from "../page/trail.tsx";
import { Decision, openDecisions, useThreadDecisions } from "./provenance.tsx";
import { QUEST_TAB } from "./tabs.ts";
import "./thread.css";

export const useThreadQuest = (threadId: string) => experimental_useRpcQuery({
  contract: threadRpc, method: "thread.quest", input: { threadId }, enabled: !!threadId,
});

export function useQuestSegmentVisible({ threadId }: ExperimentalThreadContextSegmentInput) {
  return !!useThreadQuest(threadId).data;
}

export function QuestSegmentLabel({ context, askCount, threadId }: {
  context: Omit<ThreadContext, "steps"> & { steps: readonly ThreadContext["steps"][number][] }; askCount: number; threadId?: string;
}) {
  const { job, former, name, keeper, workerStep, homeCount, paused, steps } = context;
  const keeperJob = job === "keeper" || job === "home-keeper";
  const state = askCount ? "Needs you" : context.state;
  const completed = steps.filter(({ status }) => status === "verified" || status === "done").length;
  const change = threadId ? { surface: `thread:${threadId}`, state: JSON.stringify([state, askCount, context.keeperActive, completed, workerStep]) } : undefined;
  const mark = <><ClassIcon job={job} size={16} mark={former ? "former" : undefined} /><QuestCrest {...context} size={16} change={change} /></>;
  if (former) return <>{mark}<span className="tv-thread-name">{context.holderName} · no longer leads</span></>;
  if (!keeperJob) return <>{mark}<span className="tv-thread-name" title={name}>{name}{workerStep !== null && ` · step ${workerStep}`} · reports to {keeper.name}</span>
    {paused && !isEnded(state) && <span><StateMark state={state} /> <StateWord state={state} /> <HeldTag state={state} paused /></span>}</>;
  return <>{mark}
    <strong className="tv-thread-name" title={job === "keeper" ? name : undefined}>{job === "home-keeper" ? `Home · ${homeCount} ${homeCount === 1 ? "quest" : "quests"}` : name} · {keeper.name}</strong>
    {(job === "keeper" || askCount > 0 || paused) && <span className={`tv-segment-state tv-state-${STATE_MARK[state].color}`} title={state}>
      <StateMark state={state} /><span className={paused ? undefined : "sr"}>{state}</span>
      {askCount > 0 && <><span aria-hidden="true">{askCount}</span><span className="sr">{askCount} {askCount === 1 ? "ask" : "asks"}</span></>}
    </span>}
    <HeldTag state={state} paused={paused} />
    {steps.length > 0 && <><span className="tv-quest-mini-trail"><Trail steps={steps} hasAsk={askCount > 0} compact live={false} /></span>
      <span title={`${completed} of ${steps.length} steps complete`}>{completed}/{steps.length}</span></>}
  </>;
}

export function QuestSegment({ threadId, isExpanded, onToggle }: ExperimentalThreadContextSegmentProps) {
  const { data } = useThreadQuest(threadId);
  if (!data) return null;
  return <MemberSegment context={data} threadId={threadId} expanded={isExpanded} toggle={onToggle} />;
}

function MemberSegment({ context, threadId, expanded, toggle }: { context: ThreadContext; threadId: string; expanded: boolean; toggle: () => void }) {
  const keeper = context.job === "keeper" || context.job === "home-keeper";
  const asks = useThreadDecisions(context.keeper.threadId, keeper && !context.former);
  const panel = experimental_useAppPanel();
  return <button type="button" className="tavern tv-quest-segment" title="Show quest ledger" onClick={() => {
    if (!panel.openTab({ tab: QUEST_TAB })) toggle();
  }} aria-expanded={expanded || undefined}>
    <QuestSegmentLabel context={context} threadId={threadId} askCount={asks.data ? openDecisions(asks.data).length : context.openAsks} />
  </button>;
}

export function QuestSegmentDetails({ threadId, isExpanded }: ExperimentalThreadContextSegmentProps) {
  const { data } = useThreadQuest(threadId);
  if (!isExpanded || !data) return null;
  return <div className="tv-thread-disclosure">
    <OpenAsks context={data} />
    <PageLink path={data.job === "home-keeper" ? "home" : questPath(data.questId)}>Open quest page</PageLink>
  </div>;
}

export function useOpenAsks(context: ThreadContext) {
  const decisions = useThreadDecisions(context.keeper.threadId);
  return { decisions, open: openDecisions(decisions.data) };
}

export function OpenAsks({ context }: { context: ThreadContext }) {
  const asks = useOpenAsks(context);
  return <OpenAsksContent context={context} asks={asks} />;
}

export function OpenAsksContent({ context, asks: { decisions, open }, id, hideEmpty = false }: {
  context: ThreadContext; asks: ReturnType<typeof useOpenAsks>; id?: string; hideEmpty?: boolean;
}) {
  const { current, shown } = useRetainedAsks(open);
  if (hideEmpty && decisions.data && !decisions.error && !decisions.isLoading && !shown.length) return null;
  const step = heldStepNumber(context.steps);
  const currentKeeper = !context.former && (context.job === "keeper" || context.job === "home-keeper");
  return <section id={id} className="tavern tv-thread-open" aria-label="Open asks">
    <h2 id={id && `${id}-heading`} tabIndex={id ? -1 : undefined}>Open asks{open.length > 0 && ` · ${open.length}`}</h2>
    {decisions.error && <p role="alert">Could not refresh open asks. <button type="button" className="btn" onClick={() => void decisions.refetch()}>Retry</button></p>}
    {decisions.isLoading && <p role="status">Finding open asks…</p>}
    <div className="tv-ask-list">
      {shown.map(decision => <Decision key={decision.item.id} decision={decision} panel unavailable={!!decisions.error}
        removed={!current.has(decision.item.id)} step={step ?? undefined} expanded={currentKeeper && open.length === 1} />)}
      {!hideEmpty && decisions.data && !open.length && <p>No open asks.</p>}
    </div>
  </section>;
}
