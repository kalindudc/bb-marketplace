import { Fragment, useId, useLayoutEffect, useRef, useState } from "react";
import type { WorkerChain, WorkerRecord, WorkerReport } from "../../core/worker-record.ts";
import { JOBS } from "../../core/jobs.ts";
import { plainWords } from "../../core/plain-words.ts";
import { decisionTime } from "../ask-card.tsx";
import { ClassIcon } from "../kit/class-icon.tsx";
import { Fold } from "../page/quest-pane.tsx";

const short = (sha: string) => sha.slice(0, 9);
const visible = (text: string) => plainWords(text.replace(/\b(?:[a-f0-9]{40}|[a-f0-9]{64})\b/gi, short));
const safe = (text: string, empty = "No readable text was recorded.") => visible(text) || empty;
const outcomes = { done: "Reported done", blocked: "Reported a block", question: "Asked a question", verified: "Verified", rejected: "Rejected" };
const reasons = { reported: "Reported its result", unreported: "No report before release", superseded: "Checked commit was superseded",
  "quest-closed": "Quest closed", replaced: "Another Warden checked the work" };
const currency = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{decisionTime(at)}</time>;
}

export function WorkerReports({ rows, handoff = false }: { rows: WorkerReport[]; handoff?: boolean }) {
  return <ul className="tv-records">{rows.map(row => <li key={row.id}>
    <span className="tv-record-meta"><span>{[handoff && row.author && visible(row.author), outcomes[row.verdict ?? row.status]].filter(Boolean).join(" · ")}</span><Time at={row.at} /></span>
    <span className="tv-record-text" data-content>{safe(row.summary)}</span>
    {row.evidence && <details><summary>Evidence</summary><p className="tv-record-text" data-content>{safe(row.evidence)}</p></details>}
  </li>)}</ul>;
}

export function WorkerChainRows({ rows }: { rows: WorkerChain[] }) {
  return rows.map(chain => <ol key={chain[0].id} className="tv-records" aria-label="Review sequence">
    <li>Commit <code>{short(chain[0].before)}</code></li>
    <li>{outcomes[chain[0].first]}</li>
    {chain.map(({ id, before, after, requests, last }) => <ChainRound key={id} {...{ before, after, requests, last }} />)}
  </ol>);
}

function ChainRound({ before, after, requests, last }: Pick<WorkerChain[number], "before" | "after" | "requests" | "last">) {
  return <>
    {after && after !== before && <li>Next commit <code>{short(after)}</code></li>}
    {requests.map((text, index) => <li key={index}>Re-check requested: {safe(text)}</li>)}
    {last && <li>{outcomes[last]}</li>}
  </>;
}

function BriefPreview({ text }: { text: string }) {
  const id = useId();
  const preview = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const node = preview.current;
    if (!node || expanded) return;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    return () => resize.disconnect();
  }, [expanded, text]);
  return <>
    <p id={id} ref={preview} className="tv-thread-brief" data-content data-preview={!expanded ? "" : undefined}>{text}</p>
    {(clipped || expanded) && <button type="button" className="btn ghost tv-brief-toggle" aria-controls={id}
      aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show the whole brief"}</button>}
  </>;
}

export function WorkerOwnRecord({ record, keeper, openKeeper }: { record: WorkerRecord; keeper: string; openKeeper: () => void }) {
  const { name, model, job, state, brief, handoffs, messages, reports, updates, commits, checks, costAtEnd, currentCost, hiredAt, hiredBy, keepReason, endedReason, releaseNote } = record;
  const released = state === "released";
  const cost = costAtEnd ?? currentCost;
  const identity = [JOBS[job].label, model && <span title={model}>{safe(model.split("/").at(-1) ?? "", "Model")}</span>,
    released ? "Released" : "On the quest", released ? endedReason && reasons[endedReason] : keepReason && `Kept: ${safe(keepReason)}`,
    released && releaseNote && visible(releaseNote), cost != null && `${currency.format(cost)}${released ? "" : " so far"}`].filter(Boolean);
  return <section className="tv-pane tv-worker-record" aria-label="Worker record">
    <header className="tv-title-row">
      <h1 className="tv-crest-label"><ClassIcon job={job} size={24} /><span>{safe(name, JOBS[job].label)}</span></h1>
      <button type="button" className="btn ghost" onClick={openKeeper} aria-label={`Open Keeper ${safe(keeper, "thread")}'s thread`}>{safe(keeper, "Keeper")}</button>
    </header>
    <p className="m">{identity.map((part, index) => <Fragment key={index}>{index > 0 && " · "}{part}</Fragment>)}</p>
    <Fold title="Worker brief" initiallyOpen>
      {hiredAt !== null && <p className="m">Hired {hiredBy && `by ${safe(hiredBy, "the Keeper")} `}<Time at={hiredAt} /></p>}
      {brief && <BriefPreview text={safe(brief)} />}
      {handoffs.length > 0 && <Fold title="Handed-off reports" count={handoffs.length}><WorkerReports rows={handoffs} handoff /></Fold>}
    </Fold>
    {messages.length > 0 && <Fold title="Keeper messages" count={messages.length}><ul className="tv-records">{messages.map(row => <li key={row.id}>
      <span className="tv-record-meta"><span>{safe(row.author ?? "Keeper")}{row.recheck && " · Re-check requested"}</span><Time at={row.at} /></span>
      <span className="tv-record-text" data-content>{safe(row.text)}</span>
    </li>)}</ul></Fold>}
    {reports.length > 0 && <Fold title="Reports" count={reports.length}><WorkerReports rows={reports} /></Fold>}
    {updates.length > 0 && <Fold title="Status updates" count={updates.length}><ul className="tv-records">{updates.map(row => <li key={row.id}>
      <span className="tv-record-meta"><span>{safe(row.author)}</span><Time at={row.at} /></span><span className="tv-record-text" data-content>{safe(row.text)}</span>
    </li>)}</ul></Fold>}
    {job === "warden" ? checks.length > 0 && <Fold title="Verdicts" count={checks.length}><ul className="tv-records">{checks.map(row => <li key={row.id}>
      <span className="tv-record-meta"><span>{outcomes[row.result]} commit <code>{short(row.commit)}</code></span>{row.at !== null && <Time at={row.at} />}</span>
      {row.work && <span data-content>{safe(row.work)}</span>}
      {row.supersededCommit && <span className="m">Replaces the check of <code>{short(row.supersededCommit)}</code></span>}
    </li>)}</ul></Fold> : commits.length > 0 && <Fold title="Commits" count={commits.length}><ul className="tv-records">{commits.map(row => <li key={row.id}>
      <span className="tv-record-meta"><code>{short(row.sha)}</code><Time at={row.at} /></span>
    </li>)}</ul></Fold>}
  </section>;
}
