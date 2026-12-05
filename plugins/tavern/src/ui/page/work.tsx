import { experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import type { QuestId } from "../../core/ids.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { surfacesRpc, type QuestView } from "../../core/surfaces-rpc.ts";
import { workStates, type WorkState } from "../../core/work.ts";
import { plainWords } from "../../core/plain-words.ts";

import { useViewValue } from "../view-state.ts";

const states = {
  planned: ["○", "Planned", "muted"], draft: ["○", "Draft", "muted"], "in-review": ["◐", "In review", "muted"],
  "changes-requested": ["◆", "Changes requested", "attention"], approved: ["✓", "Approved", "success"],
  queued: ["◐", "Queued", "attention"], merged: ["✓", "Merged", "success"], deployed: ["✓", "Deployed", "success"],
  "deploy-failed": ["!", "Deploy failed", "destructive-text"], closed: ["■", "Closed", "muted"], reverted: ["↶", "Reverted", "muted"],
} satisfies Record<WorkState, [string, string, string]>;

type WorkProps = { questId: QuestId; keeperThreadId: string };
export function WorkFold({ counts, initiallyOpen = false, ...props }: WorkProps & {
  counts: QuestView["workCounts"]; initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useViewValue("work", initiallyOpen);
  return <details className="tv-detail-fold tv-work" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><strong>Work</strong><span className="tv-work-summary m">{counts.length
      ? counts.map(({ state, count }) => <span key={state}>{count} {states[state][1]}</span>)
      : "No work items"}</span></summary>
    {open && (counts.length ? <WorkItems {...props} /> : <p className="m">No work items yet.</p>)}
  </details>;
}

export function WorkItems({ questId, keeperThreadId, plain = false }: WorkProps & { plain?: boolean }) {
  const navigate = useBbNavigate();
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState("");
  const [state, setState] = useState<WorkState | "">("");
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "work.list",
    input: { questId, offset, query, ...(state && { state }) } });
  const needs = new Map<string, NonNullable<typeof data>["items"]>();
  const other = new Map<string, NonNullable<typeof data>["items"]>();
  for (const item of data?.items ?? []) {
    const group = item.needsKeeper ? needs : other;
    const track = group.get(item.track) ?? [];
    track.push(item);
    group.set(item.track, track);
  }
  const tracks = (group: typeof needs) => [...group].map(([track, items]) => <div key={track}>
    <p className="tv-track-name"><strong data-content>{plain ? plainWords(track) || "Work" : track}</strong></p>
    <ul className="tv-records">{items.map(({ id, title, state, kind, owner, url, deploys }) => {
      const [glyph, label, tone] = states[state];
      return <li key={id}>
        <span className={`tv-state-${tone}`}><span aria-hidden="true">{glyph} </span>{label}{!plain && ` · ${id}`}</span>
        <strong data-content>{plain ? plainWords(title) || "Work item" : title}</strong>
        <div className="tv-record-actions">
          {url && <a href={url} target="_blank" rel="noreferrer">{kind === "pr" ? "Open PR" : "Open source"}</a>}
          <button className="btn ghost" type="button" onClick={() => navigate.toThread(owner ?? keeperThreadId)}>
            {owner ? "Owner thread" : "Keeper thread"}</button>
        </div>
        {deploys.length > 0 && <ul className="tv-work-deploys">{deploys.map(deploy => <li key={deploy.id} data-content>
          {deploy.url ? <a href={deploy.url} target="_blank" rel="noreferrer">{deploy.environment} deploy</a> : `${deploy.environment} deploy`}
          {" · "}{deploy.state}
        </li>)}</ul>}
      </li>;
    })}</ul>
  </div>);
  return <div className="tv-fold-body">
    <div className="tv-work-filters">
      <label>Search work <input type="search" value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }} /></label>
      <label>Work state <select value={state} onChange={event => { setState(event.target.value as WorkState | ""); setOffset(0); }}>
        <option value="">All states</option>
        {workStates.map(value => <option key={value} value={value}>{states[value][1]}</option>)}
      </select></label>
    </div>
    {error ? <p role="alert">{error.message} <button type="button" className="btn" onClick={refetch}>Retry</button></p>
      : !data ? <p role="status">Loading work items…</p> : <>
        {!data.items.length && <p role="status">No matching work items.</p>}
        {!!needs.size && <div><p className="tv-state-attention"><strong>Needs the Keeper</strong></p>{tracks(needs)}</div>}
        {tracks(other)}
        <div className="tv-inline-actions">
          {offset > 0 && <button type="button" className="btn" onClick={() => setOffset(Math.max(0, offset - LEDGER_PAGE_SIZE))}>Previous items</button>}
          {data.nextOffset !== null && <button type="button" className="btn" onClick={() => setOffset(data.nextOffset!)}>More items</button>}
        </div>
      </>}
  </div>;
}
