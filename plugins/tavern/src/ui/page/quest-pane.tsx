import { experimental_useAppPanel, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useState, type ReactNode } from "react";
import { keeperTakeoverLine } from "../../core/slot.ts";
import type { QuestId } from "../../core/ids.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { JOBS } from "../../core/jobs.ts";
import { LEDGER_FILTERS, surfacesRpc, type LedgerFilter, type QuestView, type WorkerDetails } from "../../core/surfaces-rpc.ts";
import { decisionTime } from "../ask-card.tsx";
import { PageLink, questPath } from "./sidebar.tsx";
import { TALK_TAB } from "./talk-tab.tsx";
import { ClassIcon } from "../kit/class-icon.tsx";
import { OutpostCharter } from "./outpost.tsx";
import { useViewValue } from "../view-state.ts";
import { WorkFold } from "./work.tsx";

const labels = { all: "All", open: "Open", answered: "Answered", alone: "Decided alone", withdrawn: "Withdrawn" };
const statuses = { open: "Open", answered: "Answered", alone: "Decided alone", withdrawn: "Withdrawn" };

export function Ledger({ questId, initialQuery = "" }: { questId: QuestId; initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<LedgerFilter>("all");
  const [offset, setOffset] = useState(0);
  const navigate = useBbNavigate();
  const input = useId();
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "ledger.search", input: { questId, filter, query, offset } });

  return <div className="tv-page-stack tv-fold-body">
    <label htmlFor={input}>Find an ask or decision</label>
    <input type="search" id={input} value={query} placeholder="Find an ask or decision" autoFocus={!!initialQuery}
      onChange={event => { setQuery(event.target.value); setOffset(0); }} />
    <div className="tv-ledger-filters" role="group" aria-label="Ledger filter">{LEDGER_FILTERS.map(value =>
      <button type="button" key={value} className="btn" aria-pressed={filter === value}
        onClick={() => { setFilter(value); setOffset(0); }}>
        {labels[value]}{data && ` · ${data.counts[value]}`}
      </button>)}</div>
    {error && <p role="alert">{error.message} <button type="button" className="btn" onClick={refetch}>Retry</button></p>}
    {!data && !error && <p role="status">Searching the ledger…</p>}
    {data && <>
      {!data.rows.length && <p role="status">No matching records.</p>}
      <ul className="tv-records">{data.rows.map(row => <li key={row.id}>
        <span className="tv-record-meta"><strong>{statuses[row.status]}</strong>
          <time dateTime={new Date(row.at).toISOString()}>{decisionTime(row.at)}</time></span>
        <span data-content>{row.question}</span>
        {row.result && <span className="m" data-content>{row.result}</span>}
        <div className="tv-record-actions">
          {row.askId && row.status === "open" && <PageLink path={questPath(questId, row.askId)}>Open ask</PageLink>}
          {row.threadId && <button type="button" className="btn ghost"
            onClick={() => navigate.toThread(row.threadId!)}>Open source thread</button>}
        </div>
      </li>)}</ul>
      <div className="tv-inline-actions">
        {offset > 0 && <button type="button" className="btn" onClick={() => setOffset(Math.max(0, offset - LEDGER_PAGE_SIZE))}>Newer records</button>}
        {data.next !== null && <button type="button" className="btn" onClick={() => setOffset(data.next!)}>Older records</button>}
      </div>
    </>}
  </div>;
}

export function Fold({ title, count, children, initiallyOpen = false, forceOpen = false }: {
  title: string; count?: number; children: ReactNode; initiallyOpen?: boolean; forceOpen?: boolean;
}) {
  const [open, setOpen] = useViewValue(`fold:${title}`, initiallyOpen || forceOpen, forceOpen);
  useEffect(() => { if (forceOpen) setOpen(true); }, [forceOpen]);
  return <details className="tv-detail-fold" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary tabIndex={0}><strong>{title}</strong>{count !== undefined && <span className="m">{count}</span>}</summary>
    {open && <div className="tv-fold-body">{children}</div>}
  </details>;
}

export function LedgerFold({ questId, count, ledger, ledgerQuery, title = "Ledger" }: {
  questId: QuestId; count?: number; ledger?: boolean; ledgerQuery?: string; title?: string;
}) {
  return <Fold title={title} count={count} forceOpen={ledger}>
    <Ledger questId={questId} initialQuery={ledgerQuery} />
  </Fold>;
}
function Items({ items, empty }: { items: { id: string; text: string }[]; empty: string }) {
  return items.length ? <ul className="tv-records">{items.map(({ id, text }) => <li key={id} data-content>{text}</li>)}</ul>
    : <p className="m">{empty}</p>;
}

export function RulesAndNotes({ plan }: { plan: QuestView["plan"] }) {
  return <>
    <Fold title="Rules" count={plan.rules.length}><Items items={plan.rules} empty="No quest rules yet." /></Fold>
    <Fold title="Plan notes" count={plan.notes.length}><Items items={plan.notes} empty="No plan notes yet." /></Fold>
  </>;
}

export function WorkerPlacement({ placement, verdict }: Pick<WorkerDetails, "placement" | "verdict">) {
  return <>
    <span className={!placement ? "m" : undefined} data-content>{placement?.label ?? "Checkout not available"} · {placement?.forge ?? "Forge not identified"}</span>
    {placement?.remote && <span className="m">held by the machine’s own policy</span>}
    {verdict && <span className="m tv-verdict-ids">{verdict.result === "verified" ? "Verified" : "Rejected"}
      {" · commit "}<code>{verdict.commit}</code>{" · tree "}<code>{verdict.tree}</code></span>}
  </>;
}

export function QuestPane({ questId, plan, ledger, ledgerQuery, workCounts, keeperThreadId, outpost }: {
  questId: QuestId; plan: QuestView["plan"]; ledger?: boolean; ledgerQuery?: string;
  workCounts?: QuestView["workCounts"]; keeperThreadId?: string; outpost?: QuestView["outpost"];
}) {
  const [visible, setVisible] = useViewValue<boolean>("quest-details", true, !!ledger);
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const { data, error, refetch, isFetching } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.details", input: { questId }, enabled: visible });
  return <aside className="tv-pane" aria-label="Quest details" id="tv-quest-details">
    <header className="tv-col-head">
      <h2>Details</h2>
      <button type="button" className="btn ghost" aria-expanded={visible} onClick={() => setVisible(!visible)}>{visible ? "Hide" : "Show details"}</button>
    </header>
    {visible && <div className="tv-pane-content">
      {outpost && <OutpostCharter outpost={outpost} />}
      {workCounts && keeperThreadId && <WorkFold questId={questId} counts={workCounts} keeperThreadId={keeperThreadId} />}
      {error && <p role="alert">{error.message} <button type="button" className="btn" onClick={refetch}>Retry</button></p>}
      {!data && !error && <p role="status">Loading quest details…</p>}
      {data && <Fold title="Workers" count={data.workers.length}>
        {data.workers.length === 0 && <p className="m">No workers yet.</p>}
        <ul className="tv-records">{data.workers.map(worker => <li key={worker.threadId}>
          <button type="button" className="btn ghost tv-identity" onClick={() => navigate.toThread(worker.threadId)}>
            <ClassIcon job={worker.job} change={{ identity: worker.threadId,
              state: JSON.stringify([worker.liveness, worker.verdict?.result, worker.verdict?.commit]), ready: !isFetching && !error }} /><strong>{worker.name}</strong> {JOBS[worker.job].label}
          </button>
          <span className="m">{worker.step !== null ? `Step ${worker.step} · ` : ""}{worker.liveness}</span>
          <WorkerPlacement {...worker} />
        </li>)}</ul>
      </Fold>}
      <LedgerFold questId={questId} count={data?.ledgerCount} ledger={ledger} ledgerQuery={ledgerQuery} />
      <RulesAndNotes plan={plan} />
      {data && <Fold title="Keepers" count={data.former.length}>
        {!data.former.length && <p className="m">No former Keepers.</p>}
        <ul className="tv-records">{data.former.map(holder => <li key={holder.threadId}>
          <span className="tv-record-meta"><strong>{holder.successorName ? keeperTakeoverLine(holder.successorName, holder.name) : holder.name} · Former</strong>
            <time dateTime={new Date(holder.endedAt).toISOString()}>{decisionTime(holder.endedAt)}</time></span>
          {holder.reason && <span className="m">{holder.reason}</span>}
          <button type="button" className="btn ghost" onClick={() => {
            if (!panel.openTab({ tab: TALK_TAB, params: { questId, former: holder.threadId }, title: `Former Keeper ${holder.name}` }))
              navigate.toThread(holder.threadId);
          }}>Read former thread</button>
        </li>)}</ul>
      </Fold>}
    </div>}
  </aside>;
}
