import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";

function At({ at, day = false }: { at: number; day?: boolean }) {
  const date = new Date(at);
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{day
    ? date.toLocaleDateString(undefined, { weekday: "short" })
    : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</time>;
}

export function Scheduled({ threadId }: { threadId: string }) {
  const [offset, setOffset] = useState(0);
  const { data, error } = experimental_useRpcQuery({ contract: surfacesRpc, method: "wakes.list", input: { threadId, offset } }) ?? {};
  if (error) return <p className="journal-cur m" role="status">Could not read scheduled wakes.</p>;
  if (!data || (!data.items.length && !offset)) return null;
  return <section className="tavern journal-scheduled" aria-label="Scheduled">
    <h3>Scheduled</h3>
    <ul>{data.items.map(({ id, kind, nextAt, intervalMs, deadline, condition, note }) => <li key={id}>
      {kind === "tick" ? <>Tick every {(intervalMs ?? 0) / 60_000} min</>
        : kind === "condition" ? <>Wake on {condition?.item ? `${condition.item} · ` : ""}{condition?.is.replaceAll("-", " ")}</>
        : <>Wake at <At at={nextAt} /></>}
      {deadline !== null && <> · until <At at={deadline} day /></>}
      {note && <span data-content> · {note}</span>}
    </li>)}</ul>
    {(offset > 0 || data.nextOffset !== null) && <div className="tv-inline-actions">
      {offset > 0 && <button type="button" className="btn" onClick={() => setOffset(Math.max(0, offset - LEDGER_PAGE_SIZE))}>Previous wakes</button>}
      {data.nextOffset !== null && <button type="button" className="btn" onClick={() => setOffset(data.nextOffset!)}>More wakes</button>}
    </div>}
  </section>;
}
