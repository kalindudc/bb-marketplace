import { experimental_useAppPanel, experimental_useRpcMutation, experimental_useRpcQuery, useComposer, type ExperimentalThreadContextSegmentInput, type ExperimentalThreadContextSegmentProps } from "@get-bb/plugin-sdk/app";
import { isEnded, standingText } from "../../core/standing.ts";
import { threadRpc, type ThreadContext } from "../../core/thread-rpc.ts";
import { useRetainedAsks } from "../retained-asks.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { QuestCrest } from "../kit/crest.tsx";
import { PageLink, questPath, StateMark } from "../page/sidebar.tsx";
import { Trail, heldStepNumber } from "../page/trail.tsx";
import { Decision, openDecisions, useThreadDecisions } from "./provenance.tsx";
import { useFitStep } from "./fit-step.ts";
import { QUEST_TAB } from "./tabs.ts";
import "./thread.css";

export const useThreadQuest = (threadId: string) => experimental_useRpcQuery({
  contract: threadRpc, method: "thread.quest", input: { threadId }, enabled: !!threadId,
});

export const showsQuestRow = (context?: ThreadContext | null) => !!context && context.questWidget === "row" && !context.rowHidden;

export function useQuestSegmentVisible({ threadId }: ExperimentalThreadContextSegmentInput) {
  const { data } = useThreadQuest(threadId);
  return !!data && !showsQuestRow(data);
}

export const useQuestRowMutation = () => experimental_useRpcMutation({ contract: threadRpc, method: "thread.setQuestRow" });

type WidgetContext = Omit<ThreadContext, "steps"> & { steps: readonly ThreadContext["steps"][number][] };
type WidgetProps = { context: WidgetContext; askCount: number; threadId?: string };
export const askWords = (count: number) => `${count} ${count === 1 ? "ask" : "asks"}`;
const stepsDone = ({ steps }: WidgetContext) => steps.filter(({ status }) => status === "verified" || status === "done").length;
const stepsWords = (context: WidgetContext, done = stepsDone(context)) => `${done} of ${context.steps.length} steps complete`;

export function widgetNames(context: WidgetContext) {
  const keeper = context.job === "keeper" || context.job === "home-keeper";
  const report = keeper ? "" : `reports to ${context.keeper.name}`;
  const name = context.former ? `${context.holderName} · no longer leads` : context.job === "home-keeper"
    ? `Home · ${context.homeCount} ${context.homeCount === 1 ? "quest" : "quests"}` : context.name;
  const full = context.former || context.job === "home-keeper" ? name : context.title;
  return { name, full, report };
}

export function widgetLabel(context: WidgetContext, askCount: number, action: string) {
  const { name, full, report } = widgetNames(context);
  return [action, name, full !== name && full, report, context.workerStep !== null && `Assigned step ${context.workerStep}`,
    !context.former && standingText(context),
    context.state !== "Paused" && context.paused && !isEnded(context.state) && "Paused",
    askCount > 0 && askWords(askCount), context.steps.length > 0 && stepsWords(context)].filter(Boolean).join(", ");
}

export function WidgetMarks({ context, askCount, threadId }: WidgetProps) {
  const change = threadId ? { surface: `thread:${threadId}`,
    state: JSON.stringify([context.state, askCount, context.keeperActive, stepsDone(context), context.workerStep]) } : undefined;
  return <><ClassIcon job={context.job} size={16} mark={context.former ? "former" : undefined} />
    <QuestCrest {...context} size={16} change={change} /></>;
}

export function WidgetState({ context, askCount, showWords = false }: WidgetProps & { showWords?: boolean }) {
  const { state, paused, former } = context;
  const persistent = state === "Blocked" || state === "Paused";
  return <>
    {!former && (state !== "Needs you" || askCount === 0) && <span className={`tv-segment-state${persistent ? "" : " tv-widget-normal-state"}`} title={standingText(context)}>
      <StateMark state={state} /><span className={showWords ? "tv-row-state-word" : "sr"}>{state}</span>
    </span>}
    {!former && paused && state !== "Paused" && !isEnded(state) && <span className="tv-segment-state" title="Paused">
      <StateMark state="Paused" /><span className={showWords ? "tv-row-state-word" : "sr"}>Paused</span>
    </span>}
    {askCount > 0 && !showWords && <span className="tv-segment-state tv-widget-asks" title={askWords(askCount)}>◆ {askCount}</span>}
  </>;
}

export function WidgetProgress({ context, askCount }: WidgetProps) {
  if (!context.steps.length) return null;
  const done = stepsDone(context);
  return <><span className="tv-quest-mini-trail"><Trail steps={context.steps} hasAsk={askCount > 0} compact /></span>
    <span className="tv-widget-count num" title={stepsWords(context, done)}>{done}/{context.steps.length}</span></>;
}

export function QuestSegmentLabel({ context, askCount, threadId }: WidgetProps) {
  const { full, name, report } = widgetNames(context);
  return <>
    <WidgetMarks context={context} askCount={askCount} threadId={threadId} />
    <span className="tv-thread-name tv-widget-full">{full}</span>
    <span className="tv-thread-name tv-widget-short">{name}</span>
    {report && <span className="tv-widget-report">{report}</span>}
    <WidgetState context={context} askCount={askCount} />
    <WidgetProgress context={context} askCount={askCount} />
  </>;
}

export function QuestSegment({ threadId, segments, isExpanded, onToggle }: ExperimentalThreadContextSegmentProps) {
  const { data } = useThreadQuest(threadId);
  if (!data || showsQuestRow(data)) return null;
  return <MemberSegment context={data} threadId={threadId} expanded={isExpanded} toggle={onToggle} segments={segments} />;
}

function MemberSegment({ context, threadId, expanded, toggle, segments }: {
  context: ThreadContext; threadId: string; expanded: boolean; toggle: () => void; segments: ExperimentalThreadContextSegmentProps["segments"];
}) {
  const { count } = useOpenAsks(context, threadId);
  const restoreRow = context.questWidget === "row";
  const label = widgetLabel(context, count, restoreRow ? "Show Tavern row" : "Show quest ledger");
  const ref = useFitStep(`${label}:${segments.map(({ key }) => key).join(",")}`);
  const panel = experimental_useAppPanel();
  const composer = useComposer();
  const { mutate, isPending, error } = useQuestRowMutation();
  return <button ref={ref} type="button" className="tavern tv-quest-segment" title={error ? "Could not show the Tavern row. Try again." : label}
    aria-label={label} aria-expanded={!restoreRow && expanded || undefined} aria-disabled={isPending || undefined} onClick={() => {
      if (isPending) return;
      if (restoreRow) void mutate({ threadId, hidden: false }).then(() => composer.focus(), () => {});
      else if (!panel.openTab({ tab: QUEST_TAB })) toggle();
    }}>
    <QuestSegmentLabel context={context} threadId={threadId} askCount={count} />
    {error && <span className="sr" role="alert">Could not show the Tavern row. Try again.</span>}
  </button>;
}

export function QuestSegmentDetails({ threadId, isExpanded }: ExperimentalThreadContextSegmentProps) {
  const { data } = useThreadQuest(threadId);
  if (!isExpanded || !data || showsQuestRow(data) || data.questWidget === "row") return null;
  return <div className="tv-thread-disclosure">
    <PageLink path={data.job === "home-keeper" ? "home" : questPath(data.questId)}>Open quest page</PageLink>
  </div>;
}

export function useOpenAsks(context: ThreadContext, threadId = context.keeper.threadId) {
  const decisions = useThreadDecisions(threadId);
  const open = openDecisions(decisions.data);
  const count = decisions.data ? open.length : threadId === context.keeper.threadId ? context.openAsks : 0;
  return { decisions, open, count };
}

export function OpenAsks({ context }: { context: ThreadContext }) {
  const asks = useOpenAsks(context);
  return <OpenAsksContent context={context} asks={asks} />;
}

export function OpenAsksContent({ context, asks: { decisions, open }, id, hideEmpty = false, composerThread }: {
  context: ThreadContext; asks: ReturnType<typeof useOpenAsks>; id?: string; hideEmpty?: boolean; composerThread?: string;
}) {
  const { current, shown } = useRetainedAsks(open);
  if (hideEmpty && decisions.data && !decisions.error && !decisions.isLoading && !shown.length) return null;
  const step = composerThread && composerThread !== context.keeper.threadId ? context.workerStep : heldStepNumber(context.steps);
  const currentKeeper = !context.former && (context.job === "keeper" || context.job === "home-keeper");
  return <section id={id} className="tavern tv-thread-open" aria-label="Open asks">
    {!composerThread && <h2 id={id && `${id}-heading`} tabIndex={id ? -1 : undefined}>Open asks{open.length > 0 && ` · ${open.length}`}</h2>}
    {decisions.error && <p role="alert">Could not refresh open asks. <button type="button" className="btn" onClick={() => void decisions.refetch()}>Retry</button></p>}
    {decisions.isLoading && <p role="status">Finding open asks…</p>}
    <div className="tv-ask-list">
      {shown.map(decision => <Decision key={decision.item.id} decision={decision} panel unavailable={!!decisions.error}
        removed={!current.has(decision.item.id)} step={step ?? undefined}
        threadId={composerThread} expanded={composerThread ? decision.item.id === open[0]?.item.id : currentKeeper && open.length === 1} />)}
      {!hideEmpty && decisions.data && !open.length && <p>No open asks.</p>}
    </div>
  </section>;
}
