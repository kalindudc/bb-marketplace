import { useState } from "react";
import type { StatusView } from "../core/status.ts";
import { useMinute } from "./surface-clock.ts";
import "./status-line.css";

export function StatusMark({ automatic }: Pick<StatusView, "automatic">) {
  return <svg className="tv-status-mark" viewBox="0 0 16 16" width="13" height="13" focusable="false" aria-hidden="true">
    {automatic ? <path d="M8 1.5v2M5.5 3.5h5l1 2v6.5l-1 1.5h-5l-1-1.5V5.5Z M6.5 7h3v3.5h-3Z" fill="none" />
      : <><path d="M13.6 1.6c-3.6.4-6.9 2.9-8.6 6.6L3.6 11.6l1 .8 1.5-1.4c3.9-.7 6.6-3.7 7.5-9.4Z" />
        <path d="M3.9 12.3 2.4 14.4" fill="none" /></>}
  </svg>;
}

const slackWords = {
  pending: "Slack delivery pending", sent: "Also sent to Slack",
  failed: "Slack delivery failed", unconfirmed: "Slack delivery not confirmed",
} as const;
const shortSlack = { pending: "Sending", sent: "Slack", failed: "Slack failed", unconfirmed: "Slack unconfirmed" } as const;

export function StatusTags({ automatic, slack }: Pick<StatusView, "automatic" | "slack">) {
  return <>
    {automatic && <span className="tv-status-auto">Automatic</span>}
    {slack && <span className="tv-status-via" title={slackWords[slack]}>
      <span className="tv-status-long">{slackWords[slack]}</span>
      <span className="tv-status-short"><span aria-hidden="true">{shortSlack[slack]}</span><span className="sr">{slackWords[slack]}</span></span>
    </span>}
  </>;
}

function StatusText({ update, inline }: { update: StatusView; inline: boolean }) {
  const now = useMinute();
  const minutes = Math.max(0, Math.floor((now - update.at) / 60_000));
  const left = (update.minutesLeft ?? 0) - minutes;
  const tail = update.ended ? " · turn ended" : left > 0 ? ` · about ${left} min left` : "";
  const long = (minutes === 0 ? "just now" : `${minutes} min ago`) + tail;
  const short = (minutes === 0 ? "now" : `${minutes}m`) + (update.ended && !inline ? tail : "");
  const [arrival, setArrival] = useState({ id: update.id, current: update.text, previous: "" });
  if (arrival.id !== update.id) setArrival({ id: update.id, current: update.text, previous: arrival.current });
  return <span className={`tv-status-line${inline ? " tv-status-inline" : ""}`}
    data-stale={update.ended && minutes >= 30 ? "" : undefined} title={`${update.author}: ${update.text} · ${long}`}>
    <span key={update.id} className="tv-status-content" data-arriving={arrival.previous && !inline ? "" : undefined}>
      <StatusMark automatic={update.automatic} />
      {arrival.previous && !inline && <span className="tv-status-old" aria-hidden="true">{arrival.previous}</span>}
      <span className="tv-status-text" data-content>{update.text}</span>
      <time className="tv-status-time" dateTime={new Date(update.at).toISOString()} title={long}>
        <span className="tv-status-long">{long}</span><span className="tv-status-short">{short}{inline && update.ended && <span className="sr"> · turn ended</span>}</span>
      </time>
      <StatusTags {...update} />
    </span>
  </span>;
}

export function StatusLine({ update, inline = false, announce = false, scope }: {
  update?: StatusView; inline?: boolean; announce?: boolean; scope?: string;
}) {
  return <>
    {announce && <span className="sr" role="status">{update && `${update.automatic ? "Automatic update from Tavern" : `Update from ${update.author}`}: ${update.text}${update.slack ? `. ${slackWords[update.slack]}.` : ""}`}</span>}
    {update && <StatusText key={scope} update={update} inline={inline} />}
  </>;
}
