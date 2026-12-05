import { experimental_useRpcQuery, experimental_useSidebarThreads } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import type { AskView } from "../../core/ask.ts";
import { compareAsks } from "../../core/needs.ts";
import { projectStanding } from "../../core/standing.ts";
import type { NeedsView } from "../../core/surfaces-rpc.ts";
import { askRpc } from "../../server/rpc.ts";
import { AskCard, RelativeTime, SettingsAsk, SettingsReceipt } from "../ask-card.tsx";
import { useMinute } from "../surface-clock.ts";
import { HeldTag, PageLink, StateMark, questPath } from "./sidebar.tsx";

type Item = NeedsView["queue"][number];
const tags = { send: "Sends as you", merge: "Merge", production: "Production command", credential: "Credentials" };
type Result = { kind: "ask"; item: AskView } | { kind: "settings"; message: string };
const toggle = (root: HTMLElement | null, id: string) =>
  root?.querySelector<HTMLElement>(`[id="ask-${id}"] .tv-ask-toggle`);

export function AskRows({ items, unavailable, expanded, focusAsk, names }: {
  items: readonly Item[]; unavailable: boolean; expanded?: string; focusAsk?: string; names?: ReadonlyMap<string, string>;
}) {
  const { threads } = experimental_useSidebarThreads();
  const sidebar = new Map(threads.map(thread => [thread.id, thread]));
  const root = useRef<HTMLDivElement>(null);
  const prior = useRef<readonly Item[]>([]);
  const [removed, setRemoved] = useState<Item[]>([]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [error, setError] = useState<{ id: string; message: string }>();
  const [focus, setFocus] = useState<{ id: string; next?: string }>();
  const itemsById = new Map(items.map(row => [row.item.id, row]));
  const shown = [...items, ...removed.filter(row => !itemsById.has(row.item.id))]
    .map(row => ({ row, id: row.item.id, createdAt: row.item.createdAt, questId: row.kind === "ask" ? row.item.questId : "" }))
    .sort(compareAsks).map(({ row }) => row);
  useEffect(() => {
    const nextIds = new Set(items.map(row => row.item.id));
    const gone = prior.current.filter(row => !nextIds.has(row.item.id));
    if (gone.length) {
      const goneIds = new Set(gone.map(row => row.item.id));
      setRemoved(old => [...old.filter(row => !nextIds.has(row.item.id) && !goneIds.has(row.item.id)), ...gone]);
    }
    prior.current = items;
  }, [items]);

  useEffect(() => {
    if (focusAsk) toggle(root.current, focusAsk)?.focus();
  }, [focusAsk]);

  useEffect(() => {
    if (!focus) return;
    const target = (focus.next && toggle(root.current, focus.next))
      || root.current?.querySelector<HTMLElement>(".tv-ask-toggle")
      || root.current?.querySelector<HTMLElement>(`[id="ask-${focus.id}"]`);
    target?.focus();
  }, [focus]);

  const settle = (id: string, result: Result) => {
    const index = items.findIndex(row => row.item.id === id);
    const next = items.slice(index + 1).find(row => row.item.id !== id && !results[row.item.id]);
    setResults(previous => ({ ...previous, [id]: result }));
    setError(undefined);
    setFocus({ id, next: next?.item.id });
  };
  return <div ref={root} className="tv-ask-list">
    {shown.map(({ kind, item }) => {
      const settled = results[item.id];
      if (settled?.kind === "ask") return <ResolvedElsewhere key={item.id} id={item.id} accepted={settled.item} />;
      if (settled?.kind === "settings") return <SettingsReceipt key={item.id} id={item.id} message={settled.message} />;
      if (!itemsById.has(item.id)) return kind === "ask" ? <ResolvedElsewhere key={item.id} id={item.id} /> : null;
      if (kind === "settings") {
        const thread = sidebar.get(item.threadId);
        return <div key={item.id}>
          <SettingsAsk ask={item} unavailable={unavailable} defaultExpanded={expanded === item.id} thread={thread}
            settled={(message, failed) => failed ? setError({ id: item.id, message }) : settle(item.id, { kind: "settings", message })}
            row={<AskSummary who={`Tavern settings · ${thread?.title?.trim() || "Settings change"}`} at={item.createdAt}
              title={`Apply ${item.changes.length} Tavern ${item.changes.length === 1 ? "setting" : "settings"}?`} tag="Confirmation" />} />
          {error?.id === item.id && <SettingsReceipt id={`${item.id}-error`} message={error.message} error focus />}
        </div>;
      }
      return <AskCard key={item.id} ask={item} unavailable={unavailable} defaultExpanded={expanded === item.id}
        onResolved={receipt => settle(item.id, { kind: "ask", item: receipt })}
        row={<AskSummary who={[names?.get(item.questId), item.asker].filter(Boolean).join(" · ")} at={item.createdAt}
          title={item.question} tag={item.exact ? tags[item.exact.kind] : undefined} />} />;
    })}
  </div>;
}

function ResolvedElsewhere({ id, accepted }: { id: string; accepted?: AskView }) {
  const { data } = experimental_useRpcQuery({ contract: askRpc, method: "ask.get", input: { id } });
  const receipt = data && data.status !== "open" ? data : accepted;
  return receipt ? <AskCard ask={receipt} /> : null;
}

function AskSummary({ who, at, title, tag }: { who: string; at: number; title: string; tag?: string }) {
  return <span className="tv-decision-row">
    <span className="tv-decision-meta"><span>{who}{tag && ` · ${tag}`}</span><RelativeTime at={at} /></span>
    <strong>{title}</strong>
  </span>;
}

export function NeedsPage({ view, unavailable }: { view: NeedsView; unavailable: boolean }) {
  const now = useMinute();
  const names = new Map(view.standings.map(row => [row.quest.questId, row.quest.shortName]));
  const blocked = view.standings.map(row => ({ ...row, ...projectStanding({ ...row, now }) }))
    .filter(row => row.state === "Blocked" && row.openAsks === 0);
  return <>
    <header className="tv-surface-heading">
      <h1>Needs you <span className="tv-count-pill">{view.count}</span></h1>
      {view.paused && <span className="tv-held">‖ Pause all is on</span>}
    </header>
    {view.count === 0 && <p className="tv-surface-empty">{blocked.length ? "No decisions waiting. Some work is blocked." : "Nothing needs you right now."}</p>}
    <AskRows items={view.queue} unavailable={unavailable} names={names} />
    {view.more.length > 0 && <ul className="tv-more-asks">{view.more.map(group => <li key={group.questId}>
      <PageLink path={questPath(group.questId, group.first)} className="btn">
        +{group.count} more from {group.name} · 2 per quest
      </PageLink>
    </li>)}</ul>}
    {blocked.length > 0 && <section className="tv-surface-section">
      <h2>Blocked with no ask</h2>
      <ul>{blocked.map(row => <li key={row.quest.questId}><PageLink path={questPath(row.quest.questId)} className="tv-blocked-link">
        <StateMark {...row} /> {row.quest.title} · {row.keeperFailed ? "Keeper failed" : row.blockedSteps ? "Blocked journal step" : "Quiet with steps open"} <HeldTag {...row} />
      </PageLink></li>)}</ul>
    </section>}
  </>;
}
