import { experimental_useAppPanel, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { keeperTakeoverLine } from "../../core/slot.ts";
import type { QuestId } from "../../core/ids.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { jobAfterName } from "../../core/jobs.ts";
import { LEDGER_FILTERS, surfacesRpc, type LedgerFilter, type LedgerRow, type QuestView, type WorkerDetails } from "../../core/surfaces-rpc.ts";
import { StatusLine } from "../status-line.tsx";
import { decisionTime } from "../ask-card.tsx";
import { PageLink, questPath } from "./sidebar.tsx";
import { TALK_TAB } from "./talk-tab.tsx";
import { ClassIcon } from "../kit/class-icon.tsx";
import { OutpostCharter } from "./outpost.tsx";
import { useViewValue, ViewScope } from "../view-state.ts";
import { WorkerChainRows, WorkerReports } from "../thread/worker-record.tsx";
import { WorkFold } from "./work.tsx";

const labels = { all: "All", open: "Open", answered: "Answered", alone: "Decided alone", withdrawn: "Withdrawn" };
const statuses = { open: "Open", answered: "Answered", alone: "Decided alone", withdrawn: "Withdrawn" };

function LedgerEntry({ row, questId, selected = false }: { row: LedgerRow; questId: QuestId; selected?: boolean }) {
  const navigate = useBbNavigate();
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => { if (selected) ref.current?.focus(); }, [row.id, selected]);
  return <li ref={ref} className={selected ? "tv-highlight" : undefined} tabIndex={selected ? -1 : undefined}>
    <span className="tv-record-meta"><strong>{statuses[row.status]}</strong>
      <time dateTime={new Date(row.at).toISOString()}>{decisionTime(row.at)}</time></span>
    <span data-content>{row.question}</span>
    {row.result && <span className="m" data-content>{row.result}</span>}
    <div className="tv-record-actions">
      {row.askId && row.status === "open" && <PageLink path={questPath(questId, row.askId)}>Open ask</PageLink>}
      {row.threadId && <button type="button" className="btn ghost" onClick={() => navigate.toThread(row.threadId!)}>Open source thread</button>}
    </div>
  </li>;
}

function LedgerSelection({ questId, anchor }: { questId: QuestId; anchor: string }) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "ledger.record", input: { questId, anchor } });
  return error ? <p role="alert">Could not open this decision. <button type="button" className="btn" onClick={refetch}>Retry loading this decision</button></p>
    : data === null ? <p role="status">This decision is no longer available.</p>
    : data ? <ul className="tv-records" aria-label="Selected decision"><LedgerEntry selected row={data} questId={questId} /></ul>
    : <p role="status">Opening the decision…</p>;
}

export function Ledger({ questId, anchor }: { questId: QuestId; anchor?: string }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LedgerFilter>("all");
  const [offset, setOffset] = useState(0);
  const input = useId();
  const [selection, setSelection] = useState(anchor);
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "ledger.search", input: { questId, filter, query, offset } });

  return <div className="tv-page-stack tv-fold-body">
    {selection && <LedgerSelection questId={questId} anchor={selection} />}
    <label htmlFor={input}>Find an ask or decision</label>
    <input type="search" id={input} value={query} placeholder="Find an ask or decision"
      onChange={event => { setSelection(undefined); setQuery(event.target.value); setOffset(0); }} />
    <div className="tv-ledger-filters" role="group" aria-label="Ledger filter">{LEDGER_FILTERS.map(value =>
      <button type="button" key={value} className="btn" aria-pressed={filter === value}
        onClick={() => { setSelection(undefined); setFilter(value); setOffset(0); }}>
        {labels[value]}{data && ` · ${data.counts[value]}`}
      </button>)}</div>
    {error && <p role="alert">{error.message} <button type="button" className="btn" onClick={refetch}>Retry</button></p>}
    {!data && !error && <p role="status">Searching the ledger…</p>}
    {data && <>
      {!data.rows.length && <p role="status">No matching records.</p>}
      <ul className="tv-records">{data.rows.filter(row => row.id !== selection).map(row =>
        <LedgerEntry key={row.id} questId={questId} row={row} />)}</ul>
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

export function LedgerFold({ questId, count, ledger, ledgerAnchor, title = "Ledger" }: {
  questId: QuestId; count?: number; ledger?: boolean; ledgerAnchor?: string; title?: string;
}) {
  return <Fold title={title} count={count} forceOpen={ledger}>
    <Ledger questId={questId} anchor={ledgerAnchor} />
  </Fold>;
}
function Items({ items, empty }: { items: { id: string; text: string }[]; empty: string }) {
  return items.length ? <ul className="tv-records">{items.map(({ id, text }) => <li key={id} data-content>{text}</li>)}</ul>
    : <p className="m">{empty}</p>;
}

export function PlanNotes({ items }: { items: QuestView["plan"]["notes"] }) {
  return items.length ? <ul className="tv-records">{items.map(({ id, title, text, source }) => <li key={id}>
    <details><summary>{title ?? "Keeper’s note"}</summary><p className="tv-record-text" data-source="true">{source ?? text}</p></details>
  </li>)}</ul> : <p className="m">No plan notes yet.</p>;
}

function RulesAndNotes({ plan, closed }: { plan: QuestView["plan"]; closed: boolean }) {
  return <>
    {(!closed || plan.rules.length > 0) && <Fold title="Rules" count={plan.rules.length}><Items items={plan.rules} empty="No quest rules yet." /></Fold>}
    {(!closed || plan.notes.length > 0) && <Fold title="Plan notes" count={plan.notes.length}><PlanNotes items={plan.notes} /></Fold>}
  </>;
}

const shortSha = (sha: string) => sha.slice(0, 9);

export function WorkerPlacement({ placement, verdict }: Pick<WorkerDetails, "placement" | "verdict">) {
  return <>
    <span className={!placement ? "m" : undefined} data-content>{placement?.label ?? "Checkout not available"} · {placement?.forge ?? "Forge not identified"}</span>
    {placement?.remote && <span className="m">held by the machine’s own policy</span>}
    {verdict && <span className="m tv-verdict-ids">{verdict.result === "verified" ? "Verified" : "Rejected"}
      {" · commit\u00a0"}<code title={`Commit ${verdict.commit}`}>{shortSha(verdict.commit)}</code>
      {" · tree\u00a0"}<code title={`Tree ${verdict.tree}`}>{shortSha(verdict.tree)}</code></span>}
  </>;
}

export function WorkerRows({ workers, live }: { workers: WorkerDetails[]; live: boolean }) {
  const navigate = useBbNavigate();
  const scope = useContext(ViewScope);
  if (!workers.length) return <p className="m">No workers yet.</p>;
  return <ul className="tv-records">{workers.map(worker => {
    const job = jobAfterName(worker.name, worker.job);
    return <li key={worker.threadId} className="tv-worker">
      <ClassIcon job={worker.job} change={{ identity: worker.threadId,
        state: JSON.stringify([worker.liveness, worker.verdict?.result, worker.verdict?.commit]), ready: live }} />
      <button type="button" className="tv-worker-open" onClick={() => navigate.toThread(worker.threadId)}>
        {worker.name}{job && <span className="m"> · {job}</span>}
      </button>
      <span className="m">{[worker.step !== null && `Step ${worker.step}`,
        worker.retention === "Running" ? worker.liveness : worker.retention ?? worker.liveness].filter(Boolean).join(" · ")}</span>
      <StatusLine update={worker.update} />
      <WorkerPlacement {...worker} />
      {(worker.latestReport || worker.handoffs?.length || worker.chains?.length) && <div className="tv-worker-extra">
        <ViewScope.Provider value={scope && `${scope}:worker:${worker.threadId}`}>
          {worker.latestReport && <Fold title="Latest report" initiallyOpen><WorkerReports rows={[worker.latestReport]} /></Fold>}
          {!!worker.handoffs?.length && <Fold title="Handed-off reports" count={worker.handoffs.length}><WorkerReports rows={worker.handoffs} handoff /></Fold>}
          {!!worker.chains?.length && <Fold title="Re-checks" count={worker.chains.length}><WorkerChainRows rows={worker.chains} /></Fold>}
        </ViewScope.Provider>
      </div>}
    </li>;
  })}</ul>;
}

export function QuestPane({ questId, plan, ledger, ledgerAnchor, workCounts, keeperThreadId, outpost, closed = false }: {
  questId: QuestId; plan: QuestView["plan"]; ledger?: boolean; ledgerAnchor?: string; closed?: boolean;
  workCounts?: QuestView["workCounts"]; keeperThreadId?: string; outpost?: QuestView["outpost"];
}) {
  const [visible, setVisible] = useViewValue<boolean>("quest-details", true, !!ledger);
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const { data, error, refetch, isFetching } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.details", input: { questId }, enabled: visible });
  const showWork = workCounts && keeperThreadId && (!closed || workCounts.some(row => row.count > 0));
  const showLedger = !closed || ledger || !!data?.ledgerCount;
  const empty = closed && data && !outpost && !showWork && !showLedger && !data.workers.length && !data.former.length &&
    !plan.rules.length && !plan.notes.length;
  return <aside className="tv-pane" aria-label="Quest details" id="tv-quest-details">
    <header className="tv-col-head">
      <h2>Details</h2>
      <button type="button" className="btn ghost" aria-expanded={visible} onClick={() => setVisible(!visible)}>{visible ? "Hide" : "Show details"}</button>
    </header>
    {visible && <div className="tv-pane-content">
      {outpost && <OutpostCharter outpost={outpost} />}
      {showWork && <WorkFold questId={questId} counts={workCounts} keeperThreadId={keeperThreadId} />}
      {error && <p role="alert">{error.message} <button type="button" className="btn" onClick={refetch}>Retry</button></p>}
      {!data && !error && <p role="status">Loading quest details…</p>}
      {empty && <p className="m">No additional details recorded.</p>}
      {data && (!closed || data.workers.length > 0) && <Fold title="Workers" count={data.workers.length}>
        <WorkerRows workers={data.workers} live={!isFetching && !error} />
      </Fold>}
      {showLedger && <LedgerFold questId={questId} count={data?.ledgerCount} ledger={ledger} ledgerAnchor={ledgerAnchor} />}
      <RulesAndNotes plan={plan} closed={closed} />
      {data && (!closed || data.former.length > 0) && <Fold title="Keepers" count={data.former.length}>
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
