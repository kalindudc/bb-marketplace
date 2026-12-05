import type { OutpostView } from "../../core/surfaces-rpc.ts";
import { Fold } from "./quest-pane.tsx";
import { CharterWatches, NoProbes } from "../charter-view.tsx";

const statuses = { ok: ["OK", "success"], warn: ["Warn", "attention"], fail: ["Failed", "destructive-text"] };

function Timestamp({ at }: { at: number }) {
  const time = new Date(at);
  return <time dateTime={time.toISOString()}>{time.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>;
}

export function OutpostCharter({ outpost }: { outpost: OutpostView }) {
  const { instructions, paths, projects, links, probes, rounds } = outpost;
  return <Fold title="Charter">
    <h3>Standing instructions</h3>
    <p className="tv-thread-brief" data-content>{instructions}</p>
    {paths.length + projects.length + links.length > 0 && <>
      <h3>Watches</h3>
      <CharterWatches paths={paths} projects={projects} links={links} className="tv-records" />
    </>}
    <h3>Checks</h3>
    {probes.length ? <ul className="tv-records" aria-label="Probe results">
      {probes.map(({ path, status, changedAt, summary, approved }) => <li key={path}>
        <span className="tv-record-meta"><code>{path}</code>{approved !== undefined && <span>{approved ? "Approved" : "Not approved"}</span>}
          <strong className={status ? `tv-state-${statuses[status][1]}` : "m"}>{status ? statuses[status][0] : "Not run"}</strong></span>
        {status && <span className="m">{changedAt === null ? "No status change recorded" : <>Changed <Timestamp at={changedAt} /></>}</span>}
        {summary && <span data-content>{summary}</span>}
      </li>)}
    </ul> : <NoProbes /> }
    {rounds.length > 0 && <>
      <h3>Standing workers</h3>
      <ul className="tv-records" aria-label="Standing rounds">
        {rounds.map(({ threadId, name, at }) => <li key={threadId}><span>{name} · {at === null ? "No round completed yet"
          : <>round done <Timestamp at={at} /></>}</span></li>)}
      </ul>
    </>}
  </Fold>;
}
