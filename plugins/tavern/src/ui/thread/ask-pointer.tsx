import { experimental_useAppPanel, useBbNavigate, useComposer } from "@get-bb/plugin-sdk/app";
import { age } from "../../core/marks.ts";
import { SetupHoldCard } from "../ask-card.tsx";
import { useMinute } from "../surface-clock.ts";
import { PANEL_PATH, questPath } from "../page/sidebar.tsx";
import { Decision, decisionsAt, openDecisions, useThreadDecisions } from "./provenance.tsx";
import { useThreadQuest } from "./quest-segment.tsx";
import { ASK_TAB } from "./tabs.ts";

export function focusThreadAsk(document: Document, threadId: string, id: string): boolean {
  const card = Array.from(document.querySelectorAll<HTMLElement>("[data-tavern-ask]")).find(element =>
    element.dataset.tavernAsk === id && element.dataset.tavernThread === threadId);
  const toggle = card?.querySelector<HTMLButtonElement>(".tv-ask-toggle");
  if (!card || !toggle) return false;
  if (toggle.getAttribute("aria-expanded") === "false") toggle.click();
  toggle.focus({ preventScroll: true });
  card.scrollIntoView({ block: "nearest", inline: "nearest" });
  return true;
}

export function ThreadDecisionBanner() {
  const { scope } = useComposer();
  return scope.kind === "thread" ? <div key={scope.threadId}>
    <DecisionBanner threadId={scope.threadId} />
    <SetupHoldCard threadId={scope.threadId} />
  </div> : null;
}

export function DecisionBanner({ threadId }: { threadId: string }) {
  const decisions = useThreadDecisions(threadId);
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const now = useMinute();
  const open = openDecisions(decisions.data);
  const oldest = open[0];
  if (!oldest) return null;
  const { item } = oldest;
  const docked = decisionsAt(open, null).filter(row => row.item.threadId === threadId && (row.kind === "settings" || !!row.item.exact));
  const question = oldest.kind === "settings" ? "Review Tavern settings changes" : oldest.item.exact?.summary ?? oldest.item.question;
  const canReply = oldest.kind === "ask" && oldest.item.threadId === threadId && oldest.item.exact?.canReply;
  const answer = () => {
    if (item.threadId === threadId && focusThreadAsk(document, threadId, item.id)) return;
    if (panel.openTab({ tab: ASK_TAB, params: { id: item.id, kind: oldest.kind } })) return;
    if (oldest.kind === "ask") navigate.toPluginPanel(PANEL_PATH, { subPath: questPath(oldest.item.questId, item.id) });
    else navigate.toPluginPanel(PANEL_PATH, { subPath: "needs" });
  };
  return <div className="tavern tv-composer-decisions">
    {!docked.includes(oldest) && <div className="tv-ask-pointer" aria-label="Oldest open Tavern ask">
      <span className="tv-pointer-title" title={question}><span aria-hidden="true">◆</span> {question}</span>
      <span className="tv-pointer-actions">
        <time dateTime={new Date(item.createdAt).toISOString()}>{age(item.createdAt, now, true)}</time>
        <button type="button" className="btn" onClick={answer}>Answer ask</button>
        {open.length > 1 && <span>+{open.length - 1} more</span>}
      </span>
      {canReply && <span className="tv-pointer-hint">Or reply “yes” or “no” here.</span>}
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
  return <aside className="tavern tv-keeper-banner" aria-label={data.former ? "Former Keeper" : "Failed Keeper"}>
    {data.former ? <>
      <p>This thread no longer leads {shortName}. Its unused approvals were voided. Forwarded messages do not approve acts.</p>
      <button type="button" className="btn" onClick={() => navigate.toThread(keeper.threadId)}>Open {keeper.name}’s thread</button>
    </> : <>
      <p>{keeper.name} failed. {failure?.replacing ? "A replacement is being prepared."
        : failure?.home ? `${failure.home.name}, the home Keeper, can replace this Keeper.` : "Replace this Keeper from Home."}</p>
      <button type="button" className="btn" onClick={() => failure?.home ? navigate.toThread(failure.home.threadId)
        : navigate.toPluginPanel(PANEL_PATH, { subPath: data.job === "home-keeper" ? "home" : questPath(data.questId) })}>
        {failure?.home ? `Open ${failure.home.name}’s thread` : data.job === "home-keeper" ? "Open Home" : "Open quest"}
      </button>
    </>}
  </aside>;
}
