import { useBbNavigate, useComposer, type PluginAppBuilder, type PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import { useArrivalRows } from "../kit/live-motion.ts";
import { age } from "../../core/marks.ts";
import { SetupHoldCard } from "../ask-card.tsx";
import { useMinute } from "../surface-clock.ts";
import { PANEL_PATH, questPath } from "../page/sidebar.tsx";
import { Decision, decisionsAt, openDecisions, useThreadDecisions } from "./provenance.tsx";
import { showsQuestRow, useQuestRowMutation, useThreadQuest } from "./quest-segment.tsx";
import { QuestRow } from "./quest-row.tsx";
import { toggleNewQuest } from "./new-quest.ts";

type RowControl = { run(hidden?: boolean): Promise<void>; hidden: boolean };
type BindRow = (key: string, control: RowControl) => () => void;

export function registerDecisionBanners(app: PluginAppBuilder) {
  const rows = new Map<string, RowControl>();
  const bind: BindRow = (key, control) => {
    rows.set(key, control);
    return () => { if (rows.get(key) === control) rows.delete(key); };
  };
  const control = (composer: PluginComposerApi) => composer.scope.kind === "thread" ? rows.get(composer.key) : undefined;
  app.composer.customize({ id: "tavern-decisions", scopes: ["thread"], banners: [
    { id: "keeper-state", chrome: "bare", component: KeeperBanner },
    { id: "quest-asks", chrome: "bare", component: () => <ThreadDecisionBanner bind={bind} /> },
  ], plusMenu: [{
    id: "show-tavern-row", label: "Show Tavern row", icon: "tavern/tavern",
    disabled: composer => control(composer)?.hidden !== true,
    run: ({ composer }) => control(composer)?.run(false),
  }] });
  app.composer.experimental_registerCommand({
    id: "toggle-tavern-row", title: "Tavern: Toggle Quest or the quest row",
    defaultShortcut: { key: "t", mod: true, alt: true },
    run: ({ composer }) => composer.scope.kind === "new-thread" ? toggleNewQuest(composer) : control(composer)?.run(),
  });
}

export function ThreadDecisionBanner({ bind }: { bind?: BindRow } = {}) {
  const composer = useComposer();
  const { scope } = composer;
  const threadId = scope.kind === "thread" ? scope.threadId : "";
  const { data } = useThreadQuest(threadId);
  const { mutate, isPending, error } = useQuestRowMutation();
  const available = data?.questWidget === "row";
  const hidden = !!data?.rowHidden;
  useEffect(() => {
    if (!bind || !threadId || !available) return;
    return bind(composer.key, { hidden, run: async (hidden) => {
      if (!isPending) await mutate(hidden === undefined ? { threadId } : { threadId, hidden }).catch(() => {});
    } });
  }, [bind, composer, threadId, available, hidden, isPending, mutate]);
  return threadId ? <div key={threadId}>
    {showsQuestRow(data) && data
      ? <QuestRow context={data} threadId={threadId} busy={isPending} hide={() => {
        void mutate({ threadId, hidden: true }).then(() => composer.focus(), () => {});
      }} />
      : <DecisionBanner threadId={threadId} />}
    {error && <p className="tavern tv-row-error" role="alert">Could not change the Tavern row. Try again.</p>}
    <SetupHoldCard threadId={threadId} />
  </div> : null;
}

export function DecisionBanner({ threadId }: { threadId: string }) {
  const decisions = useThreadDecisions(threadId);
  const [selected, setSelected] = useState<string>();
  const now = useMinute();
  const open = openDecisions(decisions.data);
  const oldest = open[0];
  const docked = decisionsAt(open, null).filter(row => row.item.threadId === threadId && (row.kind === "settings" || !!row.item.exact));
  const root = useRef<HTMLDivElement>(null);
  useArrivalRows(`thread:${threadId}`, root, docked.map(row => ({ id: row.item.id, at: row.item.createdAt })),
    !!decisions.data && !decisions.isFetching && !decisions.error, "settle");
  if (!oldest) return null;
  const { item } = oldest;
  const question = oldest.kind === "settings" ? "Review Tavern settings changes" : oldest.item.exact?.summary ?? oldest.item.question;
  const canReply = oldest.kind === "ask" && oldest.item.threadId === threadId && oldest.item.exact?.canReply;
  const shown = open.find(row => row.item.id === selected && !docked.includes(row));
  const expanded = shown?.item.id === item.id;
  const answer = () => setSelected(expanded ? undefined : item.id);
  return <div ref={root} className="tavern tv-composer-decisions">
    {!docked.includes(oldest) && <div className="tv-ask-pointer rounded-xl" aria-label="Oldest open Tavern ask">
      <span className="tv-pointer-title" title={question}><span aria-hidden="true">◆</span> {question}</span>
      <span className="tv-pointer-actions">
        <time dateTime={new Date(item.createdAt).toISOString()}>{age(item.createdAt, now, true)}</time>
        <button type="button" className="btn" aria-expanded={expanded} onClick={answer}>{expanded ? "Hide ask" : "Answer ask"}</button>
        {open.length > 1 && <span>+{open.length - 1} more</span>}
      </span>
      {canReply && <span className="tv-pointer-hint">Or reply “yes” or “no” here.</span>}
    </div>}
    {shown && <div className="tv-ask-list tv-composer-docked">
      <Decision key={shown.item.id} decision={shown} unavailable={!!decisions.error} panel focusOnOpen />
    </div>}
    {!!docked.length && <div className="tv-ask-list tv-composer-docked" aria-label="Decisions without a message">
      {docked.map(decision => <Decision key={decision.item.id} decision={decision} unavailable={!!decisions.error} threadId={threadId} expanded={false} />)}
    </div>}
  </div>;
}

export function KeeperBanner() {
  const { scope } = useComposer();
  return scope.kind === "thread" ? <KeeperState threadId={scope.threadId} /> : null;
}

function KeeperState({ threadId }: { threadId: string }) {
  const { data } = useThreadQuest(threadId);
  const navigate = useBbNavigate();
  if (!data || (!data.former && !data.failure)) return null;
  const { shortName, keeper, failure } = data;
  return <aside className="tavern tv-keeper-banner" aria-label={data.former ? "Former Keeper" : data.state === "Keeper archived" ? data.state : "Failed Keeper"}>
    {data.former ? <>
      <p>This thread no longer leads {shortName}. Its unused approvals were voided. Forwarded messages do not approve acts.</p>
      <button type="button" className="btn" onClick={() => navigate.toThread(keeper.threadId)}>Open {keeper.name}’s thread</button>
    </> : <>
      <p>{keeper.name}{data.state === "Keeper archived" ? " is archived." : " failed."} {failure?.replacing ? "A replacement is being prepared."
        : failure?.home ? `${failure.home.name}, the home Keeper, can replace this Keeper.` : "Replace this Keeper from Home."}</p>
      <button type="button" className="btn" onClick={() => failure?.home ? navigate.toThread(failure.home.threadId)
        : navigate.toPluginPanel(PANEL_PATH, { subPath: data.job === "home-keeper" ? "home" : questPath(data.questId) })}>
        {failure?.home ? `Open ${failure.home.name}’s thread` : data.job === "home-keeper" ? "Open Home" : "Open quest"}
      </button>
    </>}
  </aside>;
}
