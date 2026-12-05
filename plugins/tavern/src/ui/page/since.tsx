import { experimental_useAppPanel, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useRef } from "react";
import { useArrivalRows } from "../kit/live-motion.ts";
import { useRpcMutation } from "../rpc-input.ts";
import { useViewValue } from "../view-state.ts";
import type { QuestId } from "../../core/ids.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { historyDayBreak } from "../../core/since.ts";
import { surfacesRpc, type SinceRow } from "../../core/surfaces-rpc.ts";
import { PageLink, questPath } from "./sidebar.tsx";
import { TALK_TAB } from "./talk-tab.tsx";

function SinceSource({ row, history }: { row: SinceRow; history: boolean }) {
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const open = () => {
    if (!panel.openTab({ tab: TALK_TAB, params: {
      questId: row.questId, draft: `About your call “${row.text}”: `,
    }, title: "Revisit with Keeper" })) navigate.toPluginPanel("tavern", { subPath: questPath(row.questId) });
  };
  const path = row.askId ? `${questPath(row.questId)}/ledger/${row.askId}`
    : row.intakeId ? `home/intake/${encodeURIComponent(row.intakeId)}` : questPath(row.questId);
  return <div className="tv-record-actions">
    {row.askId && <PageLink path={path}>Open in Ledger</PageLink>}
    {row.link ? <a href={row.link} target="_blank" rel="noopener noreferrer">Open source</a>
      : row.threadId ? <button className="tv-record-link" type="button" onClick={() => navigate.toThread(row.threadId!)}>Open thread</button>
      : (!row.askId && (!history || row.intakeId)) && <PageLink path={path}>{row.intakeId ? "Open intake" : "Open quest"}</PageLink>}
    {row.decision && row.text && <button className="btn" type="button" onClick={open}>Revisit</button>}
  </div>;
}

function Rows({ rows, previous, room, history = false, live = false }: {
  rows: readonly (SinceRow & { unread?: boolean })[]; previous?: number; room: boolean; history?: boolean; live?: boolean;
}) {
  const root = useRef<HTMLUListElement>(null);
  useArrivalRows(history ? "history" : "since", root, rows, live);
  return <ul ref={root} className="tv-records">{rows.map((row, i) => {
    const day = historyDayBreak(i > 0 ? rows[i - 1].at : previous, row.at);
    const tone = /failed|rejected/i.test(row.label) ? "destructive-text"
      : /Closed|verified|Answered|Merged/.test(row.label) ? "success" : "attention";
    return <li key={row.id} data-motion-row={row.id}>
      {day && <span className="tv-record-day">{day}</span>}
      <span className="tv-record-meta"><strong className={`tv-state-${tone}`}>{row.label}</strong>
        {row.unread && <span className="tv-record-new">New</span>}
        <time dateTime={new Date(row.at).toISOString()}>{clock(row.at)}</time></span>
      {(row.text || room) && <span className={history ? "tv-record-text" : undefined} data-content>
        {row.text}{room && <span className="m">{row.text ? " · " : ""}{row.title}</span>}</span>}
      {row.caption && <span className="m">{row.caption}</span>}
      {row.source && <details><summary>{row.label === "Plan changed" ? "Read the Keeper’s notes" : "Read the saved details"}</summary>
        <p className="tv-record-text" data-source="true">{row.source}</p></details>}
      <SinceSource row={row} history={history} />
    </li>;
  })}</ul>;
}

const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const boundary = (at: number) => `${new Date(at).toLocaleDateString(undefined, { weekday: "short" })} ${clock(at)}`;

function Earlier({ questId, through, offset, previous }: { questId?: QuestId; through: number; offset: number; previous?: number }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "since.list", input: { ...(questId && { questId }), through, offset } });
  return <>
    {error ? <p role="alert">{error.message} <button className="btn" type="button" onClick={refetch}>Retry</button></p>
      : !data ? <p role="status">Loading earlier changes…</p> : <>
        <Rows rows={data.rows} previous={previous} room={!questId} />
        {data.next !== null && <EarlierFold questId={questId} through={through} offset={data.next} count={data.count}
          previous={data.rows.at(-1)?.at} />}
      </>}
  </>;
}

function EarlierFold({ questId, through, offset, count, previous }: {
  questId?: QuestId; through: number; offset: number; count: number; previous?: number;
}) {
  const [open, setOpen] = useViewValue<boolean>(`since-earlier:${offset}`, false);
  return <details className="tv-fold" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{count - offset} earlier</summary>
    {open && <Earlier questId={questId} through={through} offset={offset} previous={previous} />}
  </details>;
}

export function QuestHistory({ questId }: { questId: QuestId }) {
  const [offset, setOffset] = useViewValue<number>("history-offset", 0);
  const [through, setThrough] = useViewValue<number>("history-through", 0);
  const { data, error, refetch, isFetching } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.history",
    input: { questId, offset, ...(offset > 0 && { through }) } });
  const mark = useRpcMutation({ contract: surfacesRpc, method: "since.markRead" });
  return <section className="tv-surface-section tv-since" aria-label="History">
    <header className="tv-col-head"><h2>History</h2>
      {data && <button className="btn" type="button" disabled={!data.count || !!error || mark.isPending}
        onClick={() => void mark.mutate({ questId, through: data.through }).catch(() => {})}>Mark read</button>}
    </header>
    {error && <p role="alert">{error.message} <button className="btn" type="button" onClick={refetch}>Retry</button></p>}
    {mark.error && <p role="alert">{mark.error.message}</p>}
    {!data && !error && <p role="status">Loading quest history…</p>}
    {data && <>
      <p className="m" role="status">Since you looked: {data.count} new</p>
      <Rows key={offset} rows={data.rows} room={false} history live={offset === 0 && !isFetching && !error} />
      {!data.rows.length && <p className="m">No history recorded.</p>}
      <div className="tv-inline-actions">
        {offset > 0 && <button className="btn" type="button" onClick={() => setOffset(Math.max(0, offset - LEDGER_PAGE_SIZE))}>Newer records</button>}
        {data.next !== null && <button className="btn" type="button" onClick={() => {
          setThrough(data.through);
          setOffset(data.next!);
        }}>Older records</button>}
      </div>
    </>}
  </section>;
}

export function Since({ questId }: { questId?: QuestId }) {
  const { data, error, refetch, isFetching } = experimental_useRpcQuery({ contract: surfacesRpc, method: "since.list", input: questId ? { questId } : {} });
  const mark = useRpcMutation({ contract: surfacesRpc, method: "since.markRead" });
  return <section className="tv-surface-section tv-since" aria-label="Since you looked"
    id={questId ? undefined : "tv-room-since"} tabIndex={questId ? undefined : -1}>
    <header className="tv-col-head"><h2>Since you looked</h2>
      {data && data.count > 0 && <button type="button" className="btn" disabled={!!error || mark.isPending}
        onClick={() => void mark.mutate({ ...(questId && { questId }), through: data.through }).catch(() => {})}>Mark read</button>}
    </header>
    {error && <p role="alert">{error.message} <button className="btn" type="button" onClick={refetch}>Retry</button></p>}
    {mark.error && <p role="alert">{mark.error.message}</p>}
    {!data && !error && <p role="status">Loading recent changes…</p>}
    {data && <p className="m" role="status">{data.at !== null ? `${boundary(data.at)} · ` : ""}{data.count} new</p>}
    {data && <Rows rows={data.rows} room={!questId} live={!isFetching && !error} />}
    {data && data.next !== null && <EarlierFold key={data.through} questId={questId} through={data.through} offset={data.next}
      count={data.count} previous={data.rows.at(-1)?.at} />}
  </section>;
}
