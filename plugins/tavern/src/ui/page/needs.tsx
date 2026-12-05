import { experimental_useSidebarThreads } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import type { AskView } from "../../core/ask.ts";
import { compareAsks } from "../../core/needs.ts";
import { projectStanding } from "../../core/standing.ts";
import type { ClassName } from "../../core/marks.ts";
import type { NeedsView, SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { AskWithReceipt, RelativeTime, SettingsAsk, SettingsReceipt } from "../ask-card.tsx";
import { focusAskToggle } from "../ask-focus.ts";
import { useRetainedAsks } from "../retained-asks.ts";
import { useArrivalRows } from "../kit/live-motion.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { HearthMark, hearthWords } from "../kit/hearth.tsx";
import { QuestCrest } from "../kit/crest.tsx";
import type { QuestKind } from "../../core/quest.ts";
import { useMinute } from "../surface-clock.ts";
import { blockedReason, HeldTag, PageLink, StateMark, StateWord, questPath } from "./sidebar.tsx";

type Item = NeedsView["queue"][number];
const tags = { send: "Sends as you", merge: "Merge", production: "Production command", credential: "Credentials" };
type Result = { kind: "ask"; item: AskView } | { kind: "settings"; message: string };
const toggle = (root: HTMLElement | null, id: string) =>
  root?.querySelector<HTMLButtonElement>(`[id="ask-${id}"] .tv-ask-toggle`);

export function AskRows({ items, unavailable, expanded, focusAsk, standings, stepByQuest, motionReady = false }: {
  items: readonly Item[]; unavailable: boolean; expanded?: string; focusAsk?: string; standings?: readonly SurfaceStanding[];
  stepByQuest?: ReadonlyMap<string, number | null>; motionReady?: boolean;
}) {
  const { threads } = experimental_useSidebarThreads();
  const sidebar = new Map(threads.map(thread => [thread.id, thread]));
  const quests = new Map<string, SurfaceStanding>(standings?.map(row => [row.quest.questId, row]));
  const root = useRef<HTMLDivElement>(null);
  useArrivalRows("needs", root, items.map(({ item }) => ({ id: item.id, at: item.createdAt })), motionReady);
  const { current, shown } = useRetainedAsks(items);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [error, setError] = useState<{ id: string; message: string; details?: string }>();
  const [focus, setFocus] = useState<{ id: string; next?: string }>();
  const ordered = shown
    .map(row => ({ row, id: row.item.id, createdAt: row.item.createdAt, questId: row.kind === "ask" ? row.item.questId : "" }))
    .sort(compareAsks).map(({ row }) => row);

  useEffect(() => {
    const target = focusAsk && toggle(root.current, focusAsk);
    if (target) focusAskToggle(target);
  }, [focusAsk]);

  useEffect(() => {
    if (!focus) return;
    const target = (focus.next && toggle(root.current, focus.next)) || root.current?.querySelector<HTMLButtonElement>(".tv-ask-toggle");
    if (target) focusAskToggle(target);
    else root.current?.querySelector<HTMLElement>(`[id="ask-${focus.id}"]`)?.focus();
  }, [focus]);

  const settle = (id: string, result: Result) => {
    const index = items.findIndex(row => row.item.id === id);
    const next = items.slice(index + 1).find(row => row.item.id !== id && !results[row.item.id]);
    setResults(previous => ({ ...previous, [id]: result }));
    setError(undefined);
    const doc = root.current?.ownerDocument;
    if (doc && (root.current?.contains(doc.activeElement) || doc.activeElement === doc.body))
      setFocus({ id, next: next?.item.id });
  };
  return <div ref={root} className="tv-ask-list">
    {ordered.map(({ kind, item }) => {
      const settled = results[item.id];
      if (kind === "settings") {
        const thread = item.threadId ? sidebar.get(item.threadId) : undefined;
        const title = `Apply ${item.changes.length} Tavern ${item.changes.length === 1 ? "setting" : "settings"}?`;
        const row = <AskSummary who={thread?.title?.trim() || "Tavern settings"} at={item.createdAt}
          title={title} tag="Confirmation" />;
        if (settled?.kind === "settings") return <SettingsReceipt key={item.id} id={item.id} message={settled.message} context={row} />;
        if (!current.has(item.id) && error?.id !== item.id) return null;
        return <div key={item.id}>
          {current.has(item.id) && <SettingsAsk ask={item} unavailable={unavailable} defaultExpanded={expanded === item.id} thread={thread}
            settled={(message, failed, details) => failed ? setError({ id: item.id, message, details }) : settle(item.id, { kind: "settings", message })}
            row={row} />}
          {error?.id === item.id && <SettingsReceipt id={`${item.id}-error`} message={error.message} details={error.details} error focus />}
        </div>;
      }
      const standing = quests.get(item.questId);
      const quest = standing?.quest;
      const heldStep = stepByQuest?.get(item.questId);
      const questKind = item.identity?.kind ?? quest?.kind;
      const row = <AskSummary who={item.asker} questName={standing?.label ?? quest?.name} job={item.identity?.job} standing={standing}
        crest={questKind && { questId: item.questId, kind: questKind }}
        at={item.createdAt} title={item.exact?.kind === "production" ? item.exact.summary ?? item.exact.target : item.question}
        tag={item.exact ? tags[item.exact.kind] : undefined} production={item.exact?.kind === "production"} heldStep={heldStep ?? undefined} />;
      return <AskWithReceipt key={item.id} ask={item} unavailable={unavailable} defaultExpanded={expanded === item.id}
        removed={!current.has(item.id)} accepted={settled?.kind === "ask" ? settled.item : undefined}
        onResolved={receipt => settle(item.id, { kind: "ask", item: receipt })} row={row} />;
    })}
  </div>;
}

function AskSummary({ who, questName, job, at, title, tag, production, heldStep, standing, crest }: {
  who: string; questName?: string; job?: ClassName; at: number; title: string; tag?: string; production?: boolean; heldStep?: number;
  standing?: SurfaceStanding; crest?: { questId: string; kind: QuestKind };
}) {
  return <span className="tv-decision-row">
    <span className="tv-decision-meta">
      <span className="tv-decision-who">
        {crest && <QuestCrest {...crest} size={18} />}
        {job && <ClassIcon job={job} size={16} />}
        <span>{who}{questName && ` · ${questName}`}</span>
        {tag && <span className={production ? "tv-act-tag tv-state-destructive-text" : "tv-act-tag"}>{tag}</span>}
        {heldStep !== undefined && <span className="tv-state-attention">holds step {heldStep}</span>}
        {standing?.paused && !standing.closed && <span><StateWord {...standing} /> <HeldTag {...standing} /></span>}
      </span>
      <RelativeTime at={at} />
    </span>
    <strong>{title}</strong>
  </span>;
}

export function NeedsPage({ view, unavailable, inRoom = false, stepByQuest, focusAsk, quietTally, motionReady = false }: {
  view: NeedsView; unavailable: boolean; inRoom?: boolean; stepByQuest?: ReadonlyMap<string, number | null>; focusAsk?: string;
  quietTally?: { closed: number; answered: number }; motionReady?: boolean;
}) {
  const now = useMinute();
  const blocked = view.standings.map(row => ({ ...row, ...projectStanding({ ...row, now }) }))
    .filter(row => row.state === "Blocked" && row.openAsks === 0);
  const quiet = inRoom && !unavailable && view.count === 0 && blocked.length === 0;
  return <>
    {inRoom ? !quiet && <h2 className="tv-col-head"><span>Needs you {view.count > 0 && <><span className="tv-count-pill">{view.count}</span> <span className="tv-col-note">oldest first</span></>}</span></h2> : <header className="tv-surface-heading">
      <h1>{view.count === 0 ? "Decision queue" : `${view.count} ${view.count === 1 ? "decision" : "decisions"} waiting`}</h1>
      {view.paused && <span className="tv-held">‖ Pause all is on</span>}
    </header>}
    {quiet ? <p className="tv-quiet-line"><span title={hearthWords(view.working ?? 0)}><HearthMark lit={(view.working ?? 0) > 0} size={20} /></span><strong>Nothing needs you right now.</strong>
      {quietTally && <span className="m">Today: {quietTally.closed} {quietTally.closed === 1 ? "quest" : "quests"} closed, {quietTally.answered} {quietTally.answered === 1 ? "ask" : "asks"} answered.</span>}
    </p> : view.count === 0 && !unavailable && <p className="tv-surface-empty">{blocked.length
      ? `No decisions waiting. Blocked: ${blocked.slice(0, 2).map(row => `${row.quest.kind === "home" ? "the Home Keeper" : row.label ?? row.quest.name} (${blockedReason(row).toLowerCase()})`).join(", ")}${blocked.length > 2 ? ` and ${blocked.length - 2} more` : ""}.`
      : "Nothing needs you right now."}</p>}
    <AskRows items={view.queue} unavailable={unavailable} standings={view.standings} stepByQuest={stepByQuest}
      expanded={focusAsk} focusAsk={focusAsk} motionReady={motionReady} />
    {view.more.length > 0 && <ul className="tv-more-asks">{view.more.map(group => <li key={group.questId}>
      <PageLink path={questPath(group.questId, group.first)} className="btn">
        +{group.count} more from {group.name} · 2 per quest
      </PageLink>
    </li>)}</ul>}
    {!inRoom && blocked.length > 0 && <section className="tv-surface-section">
      <h2>Blocked with no ask</h2>
      <ul>{blocked.map(row => <li key={row.quest.questId}><PageLink path={questPath(row.quest.questId)} className="tv-blocked-link">
        <StateMark {...row} /> {row.label ?? row.quest.name} · {blockedReason(row)} <HeldTag {...row} />
      </PageLink></li>)}</ul>
    </section>}
  </>;
}
