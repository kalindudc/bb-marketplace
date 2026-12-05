import { experimental_useAppPanel, experimental_useRpcQuery, type ExperimentalThreadContextSegmentInput, type ExperimentalThreadContextSegmentProps } from "@get-bb/plugin-sdk/app";
import { STATE_MARK } from "../../core/marks.ts";
import { threadRpc, type ThreadContext } from "../../core/thread-rpc.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { PageLink, questPath, StateMark } from "../page/sidebar.tsx";
import { Trail, heldStepNumber } from "../page/trail.tsx";
import { Decision, openDecisions, useThreadDecisions } from "./provenance.tsx";
import { QUEST_TAB } from "./tabs.ts";
import "./thread.css";

export const useThreadQuest = (threadId: string) => experimental_useRpcQuery({ contract: threadRpc, method: "thread.quest", input: { threadId } });

export function useQuestSegmentVisible({ threadId }: ExperimentalThreadContextSegmentInput) {
  return !!useThreadQuest(threadId).data;
}

export function QuestSegmentLabel({ context, askCount }: { context: Omit<ThreadContext, "steps"> & { steps: readonly ThreadContext["steps"][number][] }; askCount: number }) {
  const { job, former, shortName, keeper, workerStep, homeCount, paused, steps } = context;
  const keeperJob = job === "keeper" || job === "home-keeper";
  const state = askCount ? "Needs you" : context.state;
  const completed = steps.filter(({ status }) => status === "verified" || status === "done").length;
  const mark = <ClassIcon job={job} size={16} />;
  if (former) return <>{mark}<span className="tv-thread-name">{shortName} · no longer leads</span></>;
  if (!keeperJob) return <>{mark}<span className="tv-thread-name">{shortName}{workerStep !== null && ` · step ${workerStep}`} · reports to {keeper.name}</span></>;
  return <>{mark}
    <strong className="tv-thread-name">{job === "home-keeper" ? `Home · ${homeCount} ${homeCount === 1 ? "quest" : "quests"}` : shortName}</strong>
    {(job === "keeper" || askCount > 0) && <span className={`tv-segment-state tv-state-${STATE_MARK[state].color}`} title={state}>
      <span className="sr">{state}</span><StateMark state={state} />{askCount > 0 && <><span aria-hidden="true">{askCount}</span><span className="sr">{askCount} {askCount === 1 ? "ask" : "asks"}</span></>}
    </span>}
    {paused && state !== "Done" && <span className="tv-segment-paused" title="Paused"><span aria-hidden="true">‖</span><span className="sr">paused</span></span>}
    {steps.length > 0 && <><span className="tv-quest-mini-trail"><Trail steps={steps} hasAsk={askCount > 0} compact /></span>
      <span title={`${completed} of ${steps.length} steps complete`}>{completed}/{steps.length}</span></>}
  </>;
}

export function QuestSegment({ threadId, isExpanded, onToggle }: ExperimentalThreadContextSegmentProps) {
  const { data } = useThreadQuest(threadId);
  if (!data) return null;
  if (data.former || !["keeper", "home-keeper"].includes(data.job)) return <span className="tavern tv-quest-segment">
    <QuestSegmentLabel context={data} askCount={0} />
  </span>;
  return <KeeperSegment threadId={threadId} context={data} expanded={isExpanded} toggle={onToggle} />;
}

function KeeperSegment({ threadId, context, expanded, toggle }: { threadId: string; context: ThreadContext; expanded: boolean; toggle: () => void }) {
  const asks = useThreadDecisions(threadId);
  const panel = experimental_useAppPanel();
  return <button type="button" className="tavern tv-quest-segment" title="Open quest and asks" onClick={() => {
    if (!panel.openTab({ tab: QUEST_TAB })) toggle();
  }} aria-expanded={expanded || undefined}>
    <QuestSegmentLabel context={context} askCount={openDecisions(asks.data).length} />
  </button>;
}

export function QuestSegmentDetails({ threadId, isExpanded }: ExperimentalThreadContextSegmentProps) {
  if (!isExpanded) return null;
  return <div className="tv-thread-disclosure"><OpenAsks threadId={threadId} /></div>;
}

export function OpenAsks({ threadId }: { threadId: string }) {
  const quest = useThreadQuest(threadId);
  const decisions = useThreadDecisions(threadId);
  if (!quest.data || quest.data.former || !["keeper", "home-keeper"].includes(quest.data.job)) return null;
  const open = openDecisions(decisions.data);
  const step = heldStepNumber(quest.data.steps);
  return <section className="tavern tv-thread-open" aria-label="Open asks">
    <h2>Open asks{open.length > 0 && ` · ${open.length}`}</h2>
    {decisions.error && <p role="alert">Could not refresh open asks. <button type="button" className="btn" onClick={() => void decisions.refetch()}>Retry</button></p>}
    {decisions.isLoading && <p role="status">Finding open asks…</p>}
    <div className="tv-ask-list">
      {open.map(decision => <Decision key={decision.item.id} decision={decision} panel unavailable={!!decisions.error}
        step={step ?? undefined} expanded={open.length === 1} />)}
      {decisions.data && !open.length && <p>No open asks.</p>}
    </div>
    <PageLink path={quest.data.job === "home-keeper" ? "home" : questPath(quest.data.questId)}>Open {quest.data.job === "home-keeper" ? "Home" : "quest"}</PageLink>
  </section>;
}
