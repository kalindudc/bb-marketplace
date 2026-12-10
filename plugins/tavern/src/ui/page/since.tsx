import { experimental_useAppPanel, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useRef, type ReactNode } from "react";
import { StatusMark, StatusTags } from "../status-line.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { QuestCrest } from "../kit/crest.tsx";
import { useArrivalRows } from "../kit/live-motion.ts";
import { useRpcMutation } from "../rpc-input.ts";
import { useViewValue } from "../view-state.ts";
import type { QuestId } from "../../core/ids.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { historyDayBreak } from "../../core/since.ts";
import { surfacesRpc, type SinceGroup, type SinceRow } from "../../core/surfaces-rpc.ts";
import { PageLink, questPath } from "./sidebar.tsx";
import { TALK_TAB } from "./talk-tab.tsx";
import "./since.css";

function SinceSource({ row, questId }: { row: SinceRow; questId: QuestId }) {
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
      : (!row.askId && (row.questId !== questId || row.intakeId)) && <PageLink path={path}>{row.intakeId ? "Open intake" : "Open quest"}</PageLink>}
    {row.decision && row.text && <button className="btn" type="button" onClick={open}>Revisit</button>}
  </div>;
}

type RecordRow = SinceRow & { unread?: boolean };

function StatusNote({ note, run = false }: { note: NonNullable<SinceRow["status"]>; run?: boolean }) {
  return <>
    <time dateTime={new Date(note.at).toISOString()}>{clock(note.at)}</time><StatusMark automatic={note.automatic} />
    <span className="tv-status-note-text" title={run ? note.text : undefined}>
      <span className="tv-status-author">{note.author}: </span><span data-content>{note.text}</span>
      {!run && <StatusTags {...note} />}
      {!run && note.caption && <span className="tv-status-caption">{note.caption}</span>}
    </span>
  </>;
}

function StatusRecord({ row, day }: { row: RecordRow & { status: NonNullable<SinceRow["status"]> }; day?: string | null }) {
  const { status, earlier } = row;
  return <li data-motion-row={row.id} className="tv-status-note">
    {day && <span className="tv-record-day">{day}</span>}
    {earlier?.length ? <details className="tv-status-run">
      <summary className="tv-status-note-line">
        <StatusNote note={status} run />
        <span className="tv-status-run-count">{earlier.length + 1} since {clock(earlier.at(-1)!.at)} <Glyph name="chevron" size={11} /></span>
      </summary>
      <ol>{[status, ...earlier].map(note => <li className="tv-status-note-line" key={note.id}><StatusNote note={note} /></li>)}</ol>
    </details> : <div className="tv-status-note-line"><StatusNote note={status} /></div>}
  </li>;
}

function Record({ row, previous, questId }: { row: RecordRow; previous?: number; questId: QuestId }) {
  const day = historyDayBreak(previous, row.at);
  if (row.status) return <StatusRecord row={{ ...row, status: row.status }} day={day} />;
  const tone = /failed|rejected/i.test(row.label) ? "destructive-text"
    : /Closed|verified|Answered|Merged/.test(row.label) ? "success" : "attention";
  return <li data-motion-row={row.id}>
    {day && <span className="tv-record-day">{day}</span>}
    <span className="tv-record-meta"><strong className={`tv-state-${tone}`}>{row.label}</strong>
      {row.count && <span className="m">{row.count} matching updates</span>}
      {row.unread && <span className="tv-record-new">New</span>}
      <time dateTime={new Date(row.at).toISOString()}>{clock(row.at)}</time></span>
    {row.text && <span className="tv-record-text" data-content>{row.text}</span>}
    {row.caption && <span className="m">{row.caption}</span>}
    {row.source && <details><summary>{row.label === "Plan changed" ? "Read the Keeper’s notes" : "Read the saved details"}</summary>
      <p className="tv-record-text" data-source="true">{row.source}</p></details>}
    <SinceSource row={row} questId={questId} />
  </li>;
}

function Rows({ rows, questId, live = false }: {
  rows: readonly RecordRow[]; questId: QuestId; live?: boolean;
}) {
  const root = useRef<HTMLUListElement>(null);
  useArrivalRows("history", root, rows, live);
  return <ul ref={root} className="tv-records">{rows.map((row, i) =>
    <Record key={row.id} row={row} previous={rows[i - 1]?.at} questId={questId} />)}</ul>;
}

const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const boundary = (at: number) => `${new Date(at).toLocaleDateString(undefined, { weekday: "short" })} ${clock(at)}`;

function SinceFold({ label, name, children, row }: { label: string; name: string; children: ReactNode; row?: RecordRow }) {
  const [open, setOpen] = useViewValue<boolean>(name, false);
  return <details className="tv-fold tv-since-fold" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary data-motion-row={row?.id}>{label} {row?.unread && <span className="tv-record-new">New</span>}</summary>
    {open && <div className="tv-fold-body">{children}</div>}
  </details>;
}

type Bucket = { questId: QuestId; kind: string; room: boolean; through: number; offset: number };

function RepeatRows(input: Bucket) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "since.list", input });
  return <>
    {error && <p role="alert">Could not load these changes. <button className="btn" type="button" onClick={refetch}>Retry</button></p>}
    {!data && !error && <p role="status">Loading changes…</p>}
    {data && <Rows rows={data.rows} questId={input.questId} />}
    {data?.next != null && <SinceFold label="Earlier changes" name={`since-kind:${input.questId}:${input.kind}:${data.next}`}>
      <RepeatRows {...input} offset={data.next} />
    </SinceFold>}
  </>;
}

function repeatLabel({ kind, count, latest }: SinceGroup["kinds"][number]) {
  if (kind === "plan-changed") return `${count} plan changes`;
  if (kind === "worker-report") return `${count} worker reports`;
  if (kind === "keeper-check") return `${count} Keeper checks`;
  return `${count} related records · Latest: ${latest.label}`;
}

function SinceGroups({ groups, through, room, live }: { groups: SinceGroup[]; through: number; room: boolean; live: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useArrivalRows("since", root, groups.flatMap(group => group.kinds.map(({ latest }) => latest)), live);
  return <div className="tv-since-groups" ref={root}>{groups.map(group => <section key={group.questId} className="tv-since-group">
    <header className="tv-since-heading" data-peek-row>
      <PageLink path={questPath(group.questId)} peek={group.questId} className="tv-crest-label">
        <QuestCrest questId={group.questId} kind={group.questKind} size={18} /><strong>{group.title}</strong>
      </PageLink>
      <span className="m">{group.count} {group.count === 1 ? "change" : "changes"}</span>
    </header>
    <ul className="tv-records">{group.kinds.map((bucket, index) => bucket.count === 1
      ? <Record key={bucket.kind} row={bucket.latest} questId={group.questId}
        previous={group.kinds[index - 1]?.count === 1 ? group.kinds[index - 1].latest.at : undefined} />
      : <li className="tv-since-repeat" key={bucket.kind}>
        <SinceFold name={`since-kind:${group.questId}:${bucket.kind}`} label={repeatLabel(bucket)} row={bucket.latest}>
          <RepeatRows questId={group.questId} kind={bucket.kind} offset={0} room={room} through={through} />
        </SinceFold>
      </li>)}</ul>
  </section>)}</div>;
}

export function QuestHistory({ questId }: { questId: QuestId }) {
  return <section className="tv-surface-section tv-since" aria-label="History">
    <SinceFold name="history-open" label="History"><HistoryRecords questId={questId} /></SinceFold>
  </section>;
}

const historyLabels: Readonly<Record<string, string>> = {
  "forge-event": "Pull request and deploy updates",
  "standing-changed": "Standing changes",
  "worker-report": "Worker reports",
  "keeper-check": "Keeper checks",
  "plan-changed": "Plan changes",
  "work-state": "Work state changes",
  "held-act-waiting": "Approval requested",
  "held-act-approved": "Approval given",
  "held-act-declined": "Approval declined",
  "held-act-used": "Approval used",
  "held-act-expired": "Approval expired",
  "held-act-refused-at-use": "Approval refused",
  "status": "Status updates",
};

function historyLabel(kind: string) {
  return historyLabels[kind] ?? kind.replaceAll("-", " ").replace(/^./, letter => letter.toUpperCase())
    .replace(/\b(keeper|raven)\b/gi, word => word[0].toUpperCase() + word.slice(1));
}

function HistoryRecords({ questId }: { questId: QuestId }) {
  const [offset, setOffset] = useViewValue<number>("history-offset", 0);
  const [through, setThrough] = useViewValue<number>("history-through", 0);
  const [kind, setKind] = useViewValue<string>("history-kind", "");
  const { data, error, refetch, isFetching } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.history",
    input: { questId, offset, ...(offset > 0 && { through }), ...(kind && { kind }) } });
  const kinds = data?.kinds ?? [];
  const options = kind && !kinds.includes(kind) ? [...kinds, kind] : kinds;
  return <>
    <div className="tv-work-filters">
      <label>Record type <select value={kind} onChange={event => { setKind(event.target.value); setOffset(0); }}>
        <option value="">All records</option>
        {options.map(value => [value, historyLabel(value)]).sort((a, b) => a[1].localeCompare(b[1]))
          .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
    </div>
    {error && <p role="alert">{error.message} <button className="btn" type="button" onClick={refetch}>Retry</button></p>}
    {!data && !error && <p role="status">Loading quest history…</p>}
    {data && <>
      <Rows key={`${kind}:${offset}`} rows={data.rows} questId={questId} live={offset === 0 && !isFetching && !error} />
      {!data.rows.length && <p className="m" role="status">{kind ? "No matching records." : "No history recorded."}</p>}
      <div className="tv-inline-actions">
        {offset > 0 && <button className="btn" type="button" onClick={() => setOffset(Math.max(0, offset - LEDGER_PAGE_SIZE))}>Newer records</button>}
        {data.next !== null && <button className="btn" type="button" onClick={() => {
          setThrough(data.through);
          setOffset(data.next!);
        }}>Older records</button>}
      </div>
    </>}
  </>;
}

function EarlierGroups({ questId, through, offset }: { questId?: QuestId; through: number; offset: number }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "since.groups", input: { ...(questId && { questId }), through, offset } });
  return <>
    {error && <p role="alert">Could not load earlier quests. <button className="btn" type="button" onClick={refetch}>Retry</button></p>}
    {!data && !error && <p role="status">Loading earlier quests…</p>}
    {data && <SinceGroups groups={data.groups} through={data.through} room={!questId} live={false} />}
    {data?.next != null && <SinceFold label="Earlier quests" name={`since-earlier:${data.next}`}>
      <EarlierGroups questId={questId} through={through} offset={data.next} />
    </SinceFold>}
  </>;
}

export function Since({ questId }: { questId?: QuestId }) {
  const { data, error, refetch, isFetching } = experimental_useRpcQuery({ contract: surfacesRpc, method: "since.groups", input: questId ? { questId } : {} });
  const mark = useRpcMutation({ contract: surfacesRpc, method: "since.markRead" });
  return <section className="tv-surface-section tv-since" aria-label="Since you looked"
    id={questId ? undefined : "tv-room-since"} tabIndex={questId ? undefined : -1}>
    <header className="tv-col-head"><h2>Since you looked</h2>
      {data && <button type="button" className="btn" disabled={!data.count || !!error || mark.isPending}
        onClick={() => void mark.mutate({ ...(questId && { questId }), through: data.through }).catch(() => {})}>Mark read</button>}
    </header>
    {error && <p role="alert">{error.message} <button className="btn" type="button" onClick={refetch}>Retry</button></p>}
    {mark.error && <p role="alert">{mark.error.message}</p>}
    {!data && !error && <p role="status">Loading recent changes…</p>}
    {data && <p className="m" role="status">{data.at !== null ? `${boundary(data.at)} · ` : ""}{data.count} new</p>}
    {data && <SinceGroups groups={data.groups} through={data.through} room={!questId} live={!isFetching && !error} />}
    {data?.next != null && <SinceFold label="Earlier quests" name={`since-earlier:${data.next}`}>
      <EarlierGroups questId={questId} through={data.through} offset={data.next} />
    </SinceFold>}
    {data && !data.groups.length && <p className="m">No changes recorded.</p>}
  </section>;
}
