import { experimental_useAppPanel, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useRpcMutation } from "../rpc-input.ts";
import { useViewValue } from "../view-state.ts";
import type { QuestId } from "../../core/ids.ts";
import { historyDayBreak } from "../../core/since.ts";
import { surfacesRpc, type SinceRow } from "../../core/surfaces-rpc.ts";
import { PageLink, questPath } from "./sidebar.tsx";
import { TALK_TAB } from "./talk-tab.tsx";

function SinceSource({ row }: { row: SinceRow }) {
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
    {row.link ? <a href={row.link} target="_blank" rel="noopener noreferrer">Open source</a>
      : row.threadId ? <button className="tv-record-link" type="button" onClick={() => navigate.toThread(row.threadId!)}>Open thread</button>
      : <PageLink path={path}>{row.askId ? "Open in Ledger" : row.intakeId ? "Open intake" : "Open quest"}</PageLink>}
    {row.decision && <button className="btn" type="button" onClick={open}>Revisit</button>}
  </div>;
}

function Rows({ rows, previous, room }: {
  rows: readonly SinceRow[]; previous?: number; room: boolean;
}) {
  return <ul className="tv-records">{rows.map((row, i) => {
    const day = historyDayBreak(i > 0 ? rows[i - 1].at : previous, row.at);
    const tone = /failed|rejected/i.test(row.label) ? "destructive-text"
      : /Closed|verified|Answered|Merged/.test(row.label) ? "success" : "attention";
    return <li key={row.id}>
      {day && <span className="tv-record-day">{day}</span>}
      <span className="tv-record-meta"><strong className={`tv-state-${tone}`}>{row.label}</strong>
        <time dateTime={new Date(row.at).toISOString()}>{clock(row.at)}</time></span>
      <span data-content>{row.text}{room && <span className="m"> · {row.title}</span>}</span>
      <SinceSource row={row} />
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

export function Since({ questId }: { questId?: QuestId }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "since.list", input: questId ? { questId } : {} });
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
    {data && <Rows rows={data.rows} room={!questId} />}
    {data && data.next !== null && <EarlierFold key={data.through} questId={questId} through={data.through} offset={data.next}
      count={data.count} previous={data.rows.at(-1)?.at} />}
  </section>;
}
