import { memo, useEffect, useState } from "react";
import type { Evidence, JournalEntry } from "../../core/journal.ts";

export function JournalTitle() { return <>Journal <span className="anc">checklist</span></>; }

/** The checklist mark: shape carries the status so it reads without colour. */
export function StatusMark({ status, size = 16 }: { status: JournalEntry["status"]; size?: number }) {
  return (
    <svg className={`smark s-${status}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect className="box" x="1.5" y="1.5" width="13" height="13" />
      {status === "doing" && <rect className="fill" x="5" y="5" width="6" height="6" />}
      {(status === "done" || status === "verified") && <path className="tick" d="M4.2 8.3 6.9 11 11.9 5.2" />}
      {status === "blocked" && <path className="bar" d="M4.5 8h7" />}
      {status === "rejected" && <path className="tick" d="M5 5l6 6M11 5l-6 6" />}
    </svg>
  );
}

export function safeHref(ref: string) { try { const url = new URL(ref); return ["http:", "https:"].includes(url.protocol) ? url.href : null; } catch { return null; } }
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Relative under a week, a calendar date after that; never "20771d ago". */
export function timeAgo(at: number, now = Date.now()) {
  const diff = now - at;
  const min = Math.floor(Math.max(0, diff) / 60000);
  if (diff < -60000) { const ahead = Math.ceil(-diff / 60000); return ahead < 60 ? `in ${ahead}m` : ahead < 1440 ? `in ${Math.round(ahead / 60)}h` : `on ${dateLabel(at, now)}`; }
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  if (min < 1440) return `${Math.floor(min / 60)}h ago`;
  if (min < 7 * 1440) return `${Math.floor(min / 1440)}d ago`;
  return dateLabel(at, now);
}
function dateLabel(at: number, now: number) { const d = new Date(at); const sameYear = d.getFullYear() === new Date(now).getFullYear(); return `${d.getDate()} ${MONTHS[d.getMonth()]}${sameYear ? "" : ` ${d.getFullYear()}`}`; }
/** Wall-clock time in the viewer's zone, with the date when it is not today: "03:12", "Nov 13 22:40". `now` comes from the caller's useToday (or useNow), never from render, so the text turns at midnight. */
export function useNow() { const [now, setNow] = useState(Date.now); useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(timer); }, []); return now; }
export const TimeAgo = memo(function TimeAgo({ at, showTitle = true }: { at: number; showTitle?: boolean }) { const now = useNow(); return <time className="ago" dateTime={new Date(at).toISOString()} title={showTitle ? new Date(at).toLocaleString() : undefined}>{timeAgo(at, now)}</time>; });

export function EvidenceList({ evidence }: { evidence: readonly Evidence[] }) {
  return <ul className="evidence-list" aria-label="Evidence">{evidence.map((e, i) => {
    const href = safeHref(e.ref);
    return <li key={i}><span className="ek">{e.kind}</span><span className="er">
      {href ? <a href={href} target="_blank" rel="noreferrer" title={e.ref}>{e.ref}</a> : <code title={e.ref}>{e.ref}</code>}
      {e.exitCode !== undefined && <span className={`exit ${e.exitCode === 0 ? "ok" : "bad"}`}>exit {e.exitCode}</span>}
    </span>{e.detail && <span className="ed">{e.detail}</span>}</li>;
  })}</ul>;
}
