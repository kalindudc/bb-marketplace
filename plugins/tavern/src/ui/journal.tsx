import {
  experimental_useRpcMutation, experimental_useRpcQuery, experimental_useThreadContextKind,
  type ExperimentalThreadContextSegmentProps, type ExperimentalThreadContextSegmentInput,
} from "@get-bb/plugin-sdk/app";
import { journalRpc } from "../server/journal-rpc.ts";

const useJournal = (threadId: string, summary?: true) =>
  experimental_useRpcQuery({ contract: journalRpc, method: "journal.get", input: summary ? { threadId, summary } : { threadId } });

export function useJournalSegment({ threadId }: ExperimentalThreadContextSegmentInput) {
  const kind = experimental_useThreadContextKind();
  const { data } = useJournal(threadId, true);
  return kind === "banner" && Boolean(data?.total);
}

function JournalIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9"
    strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true" className="shrink-0">
    <path d="M3.5 5.5 5.5 7.5 9 4M12.5 6h8M3.5 11.5 5.5 13.5 9 10M12.5 12h8M4 16h4v4H4ZM12.5 18h8" />
  </svg>;
}

const count = ({ done, total }: { done: number; total: number }) => `${done} of ${total}`;
const blocker = (blocked: number) => blocked > 0 ? `, ${blocked} blocked` : "";

export function JournalSummary({ threadId, isExpanded, onToggle }: ExperimentalThreadContextSegmentProps) {
  const { data } = useJournal(threadId, true);
  if (!data?.total) return null;
  return <button type="button" data-tavern-journal aria-label={`Journal: ${count(data)} complete${blocker(data.blocked)}`}
    aria-expanded={isExpanded} onClick={onToggle}
    className="inline-flex min-h-11 items-center gap-2 px-2 text-sm text-foreground hover:bg-state-hover focus-visible:outline focus-visible:outline-ring">
    <JournalIcon />
    <span>{count(data)}</span>
    {data.blocked > 0 && <span aria-hidden="true">· {data.blocked} blocked</span>}
  </button>;
}

export function JournalCard({ threadId }: Pick<ExperimentalThreadContextSegmentInput, "threadId">) {
  const { data, error } = useJournal(threadId);
  const edit = experimental_useRpcMutation({ contract: journalRpc, method: "journal.edit" });
  if (error) return <p role="alert">Could not load the journal: {error.message}</p>;
  if (!data?.total) return null;
  return <div data-tavern-journal className="min-w-0 space-y-2 text-sm text-foreground">
    <div className="flex items-center gap-2"><JournalIcon />{count(data)} complete{blocker(data.blocked)}</div>
    <ul className="max-h-72 space-y-1 overflow-y-auto" aria-label="Journal entries">
      {data.entries.map((entry) => {
        const action = entry.status === "done" || entry.status === "verified" ? "reopen" : "done";
        const label = action === "done" ? "Mark done" : "Reopen";
        return <li key={entry.id} className={`flex items-start gap-2 ${entry.parent ? "ms-3 border-s border-border-seam ps-2" : ""}`}>
          <div className="min-w-0 flex-1 break-words">
            <div>{entry.text}</div>
            <div>{entry.status} · {entry.evidence} evidence</div>
            {entry.owner && <div>Owner: {entry.owner}{entry.ownerIdleSince !== null && <>
              {" · idle since "}<time dateTime={new Date(entry.ownerIdleSince).toISOString()}>
                {new Date(entry.ownerIdleSince).toLocaleString()}
              </time>
            </>}</div>}
            {entry.lastNote && <div>{entry.lastNote}</div>}
          </div>
          <button type="button" aria-label={`${label}: ${entry.text}`} title={label} disabled={edit.isPending}
            className="min-h-11 min-w-11 shrink-0 rounded-md border border-border-seam px-2 hover:bg-state-hover focus-visible:outline focus-visible:outline-ring disabled:opacity-60"
            onClick={() => { void edit.mutate({ threadId, id: entry.id, action }).catch(() => {}); }}>
            <span aria-hidden="true">{action === "done" ? "✓" : "↶"}</span>
          </button>
        </li>;
      })}
    </ul>
    {edit.error && <p role="alert">{edit.error.message}</p>}
  </div>;
}

export function JournalDetails(props: ExperimentalThreadContextSegmentProps) {
  return props.isExpanded ? <JournalCard threadId={props.threadId} /> : null;
}
