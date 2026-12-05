import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useRpcMutation } from "../rpc-input.ts";
import { useState } from "react";
import type { QuestId } from "../../core/ids.ts";
import { notesRpc } from "../../core/notes-rpc.ts";
import { plainWords } from "../../core/plain-words.ts";
import { Fold } from "../page/quest-pane.tsx";
import { decisionTime } from "../ask-card.tsx";
import type { NoteMetadata } from "../../core/notes.ts";

const labels = { finding: "Finding", decision: "Decision", howto: "How-to", status: "Status", scratch: "Scratch" };

export function NoteBody({ note: { questId, owner, key }, plain = false }: {
  note: Pick<NoteMetadata, "questId" | "owner" | "key">; plain?: boolean;
}) {
  const { data, error, refetch } = experimental_useRpcQuery({ contract: notesRpc, method: "notes.read", input: { questId, owner, key } });
  if (error) return <p role="alert">{error.message} <button type="button" className="btn" onClick={refetch}>Retry</button></p>;
  if (!data) return <p role="status">Opening note…</p>;
  return <>
    <p className="m">{data.source === "command" ? "From the notes store" : "Local Markdown copy"}</p>
    {data.warning && <p role="alert">{data.warning}</p>}
    <p className="tv-thread-brief" data-content>{plain ? plainWords(data.text) : data.text}</p>
  </>;
}

export function NoteRow({ note, canResend }: { note: NoteMetadata; canResend: boolean }) {
  const [open, setOpen] = useState(false);
  const [warning, setWarning] = useState<string>();
  const send = useRpcMutation({ contract: notesRpc, method: "notes.resend" });
  return <li>
    <details className="tv-detail-fold" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary tabIndex={0}><strong data-content>{note.title}</strong></summary>
      {open && <div className="tv-fold-body"><NoteBody note={note} /></div>}
    </details>
    <span className="tv-record-meta m">{labels[note.kind]} · {note.owner === "keeper" ? "Keeper" : note.owner} · {note.localOnly ? "Local only" : "Synced"}
      <time dateTime={new Date(note.updated).toISOString()}>{decisionTime(note.updated)}</time>
    </span>
    <div className="tv-record-actions">
      {note.url && !note.localOnly && <a href={note.url} target="_blank" rel="noopener noreferrer">Open in notes store</a>}
      {note.localOnly && canResend && <button type="button" className="btn" disabled={send.isPending}
        aria-label={`Re-send ${note.title}`} title="Check your notes store first to avoid a duplicate." onClick={() => {
          setWarning(undefined);
          void send.mutate({ questId: note.questId, owner: note.owner, key: note.key }).then(result => setWarning(result.warning), () => {});
        }}>{send.isPending ? "Sending…" : "Re-send"}</button>}
    </div>
    {(send.error || warning) && <p role="alert">{send.error?.message ?? warning}</p>}
  </li>;
}

export const useMemberNotes = (questId: QuestId) => experimental_useRpcQuery({ contract: notesRpc, method: "notes.list", input: { questId } });

export function MemberNotes({ questId }: { questId: QuestId }) {
  const notes = useMemberNotes(questId);
  return <Fold title="Notes" count={notes.data?.notes.length}><MemberNotesContent {...notes} /></Fold>;
}

export function MemberNotesContent({ data, error, refetch }: ReturnType<typeof useMemberNotes>) {
  return <>
    {error && <p role="alert">{error.message} <button type="button" className="btn" onClick={refetch}>Retry</button></p>}
    {!data && !error && <p role="status">Loading notes…</p>}
    {data?.canResend && data.notes.some(note => note.localOnly) && <p className="m">Check your notes store before re-sending to avoid a duplicate.</p>}
    {data && (data.notes.length ? <ul className="tv-records">
      {data.notes.map(note => <NoteRow key={JSON.stringify([note.owner, note.key])} note={note} canResend={data.canResend} />)}
    </ul> : <p className="m">No member notes yet.</p>)}
  </>;
}
