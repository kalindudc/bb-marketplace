import { useEffect, useState, type CSSProperties } from "react";
import { experimental_ThreadContextCardRow as CardRow, experimental_useAppPanel, experimental_useRpcMutation, experimental_useRpcQuery, experimental_useThreadContextKind, type ExperimentalThreadContextCardProps, type ExperimentalThreadContextSegmentInput, type ExperimentalThreadContextSegmentProps } from "@get-bb/plugin-sdk/app";
import { journalRpc, type JournalNotebookEntry as JournalEntry } from "../../server/journal-rpc.ts";
import { closed } from "../../core/journal.ts";
import { Glyph } from "../kit/glyphs.tsx";
import { StatusMark } from "../kit/primitives.tsx";
import { QueryState, SkBlock, SkGlyph, SkLine, Skeleton, useSkeletonDelay } from "../kit/skeleton.tsx";
import { readRemembered, writeRemembered, useRememberedWidth } from "../kit/remember.ts";
import { JOURNAL_TAB } from "./tabs.ts";
import { useCardShown, useCardShownRef } from "./card-shown.ts";
import "./journal-segment.css";

type JournalProgress = { done: number; total: number; blocked: number };

/** "Journal (checklist): 17 of 22 done, 1 blocked": the accessible name and tooltip at every width. */
export function journalSummaryLabel({ done, total, blocked }: JournalProgress) {
  return `Journal (checklist): ${done} of ${total} done${blocked > 0 ? `, ${blocked} blocked` : ""}`;
}

/** The current entry first, then the open entries in journal order (each top-level entry followed by its steps). */
export function nextEntries(entries: JournalEntry[], currentId: string | null, limit: number) {
  const open = entries.filter(e => !closed(e));
  const current = open.find(e => e.id === currentId);
  const list = current ? [current, ...open.filter(e => e !== current)] : open;
  return { shown: list.slice(0, limit), more: Math.max(0, list.length - limit) };
}

function useProgress(threadId: string) {
  return experimental_useRpcQuery({ contract: journalRpc, method: "journal.get", input: { threadId, summary: true } });
}

/**
 * The journal shows in exactly one place: in the card's section while the pane really shows the card, above the composer otherwise.
 * bb reports "card" for wide panes even while the card is hidden, so the kind alone is not enough (card-shown.ts); an unknown card reads
 * as not shown, which keeps the segment rather than losing the journal.
 */
export function useJournalSegmentVisible({ threadId }: ExperimentalThreadContextSegmentInput) {
  const kind = experimental_useThreadContextKind();
  const cardShown = useCardShown(threadId);
  const query = useProgress(threadId);
  const [seenWidth] = useState(() => segmentSeenWidth(threadId));
  // While the journal loads, the segment holds its place only where this device last saw it, so bb's row never gains a stranger.
  const has = query.data ? query.data.total > 0 : query.isLoading && seenWidth > 0;
  return has && !(kind === "card" && cardShown);
}

const segmentKey = (threadId: string) => `skel:thread:segment:${threadId}`;
/** The summary's width when this device last drew it on this thread, 0 when it did not: the skeleton takes it, so git's segment beside it stays put. */
function segmentSeenWidth(threadId: string) { const v = readRemembered<number>(segmentKey(threadId)); return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(400, Math.round(v))) : 0; }
function useRememberSegmentWidth(threadId: string, empty: boolean) {
  const key = segmentKey(threadId);
  const ref = useRememberedWidth<HTMLButtonElement>(key);
  useEffect(() => {
    if (empty && readRemembered<number>(key) !== 0) writeRemembered(key, 0);
  }, [key, empty]);
  return ref;
}

/** The summary while the journal loads: its mark, bar and count as shapes, at bb's segment height and the width it last had. */
export function SkJournalSegment({ width, shown }: { width: number; shown: boolean }) {
  return <Skeleton label="the journal" shown={shown} className="tavern jseg-sum jseg-skel">
    <span className="jseg-skel-in" style={{ "--jseg-w": `${width}px` } as CSSProperties}><SkGlyph size={14} /><SkBlock w={34} h={4} className="jseg-skbar" /><SkLine w="5ch" /></span>
  </Skeleton>;
}

/** The journal mark from icons/journal.svg, drawn inline so it renders wherever bb's icon registry has not loaded Tavern's set. */
function JournalMark({ size = 14 }: { size?: number }) {
  return <svg className="tavern-glyph jseg-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="square" strokeLinejoin="miter"><path d="M3.5 5.5 5.5 7.5 9 4M12.5 6h8M3.5 11.5 5.5 13.5 9 10M12.5 12h8M4 16h4v4H4ZM12.5 18h8" /></svg>;
}

function ProgressBar({ progress }: { progress: JournalProgress }) {
  const { done, total, blocked } = progress;
  if (total === 0) return null;
  return <span className="jseg-bar" aria-hidden="true"><i className="d" style={{ flexGrow: done }} /><i className="b" style={{ flexGrow: blocked }} /><i className="o" style={{ flexGrow: Math.max(0, total - done - blocked) }} /></span>;
}

export function JournalSegmentSummary({ threadId }: ExperimentalThreadContextSegmentProps) {
  const query = useProgress(threadId);
  const { openJournal } = useJournalActions(threadId);
  const progress = query.data;
  const [seenWidth] = useState(() => segmentSeenWidth(threadId));
  const loading = !query.data && query.isLoading && seenWidth > 0;
  const shown = useSkeletonDelay(loading);
  const ref = useRememberSegmentWidth(threadId, progress?.total === 0);
  if (loading) return <SkJournalSegment width={seenWidth} shown={shown} />;
  if (!progress || progress.total === 0) return null;
  const label = journalSummaryLabel(progress);
  return (
    <button ref={ref} type="button" data-segment-summary className="tavern jseg-sum" aria-label={label} title={`${label}. Open the journal`} onClick={() => openJournal()}>
      <JournalMark />
      <ProgressBar progress={progress} />
      <span className="jseg-n num"><span className="jseg-long">{progress.done} of {progress.total}</span><span className="jseg-short">{progress.done}/{progress.total}</span></span>
      {progress.blocked > 0 && <span className="jseg-blk"><StatusMark status="blocked" size={12} /><span className="num">{progress.blocked}</span></span>}
      <Glyph name="chevron" size={11} className="jseg-chev" />
    </button>
  );
}

function useJournalActions(threadId: string) {
  const panel = experimental_useAppPanel();
  const edit = experimental_useRpcMutation({ contract: journalRpc, method: "journal.edit" });
  const [error, setError] = useState<unknown>(null);
  const openJournal = (focus?: string) => panel.openTab({ tab: JOURNAL_TAB, ...(focus ? { params: { focus } } : {}) });
  const tick = (entry: JournalEntry) => {
    setError(null);
    void edit.mutate({ threadId, action: "done", id: entry.id }).catch(setError);
  };
  const tickLabel = (entry: JournalEntry) => `Mark “${entry.text}” done`;
  return { openJournal, tick, tickLabel, pending: edit.isPending, error };
}

/** The thread context card's Journal section: the same glance as the segment, in bb's card rows. Its root tells the segment when the card is on screen. */
export function JournalCardSection({ threadId }: ExperimentalThreadContextCardProps) {
  const progress = useProgress(threadId).data;
  const ref = useCardShownRef(threadId);
  if (!progress || progress.total === 0) return null;
  return <div ref={ref} className="jseg-card"><CardSectionRows threadId={threadId} progress={progress} /></div>;
}

function CardSectionRows({ threadId, progress }: { threadId: string; progress: JournalProgress }) {
  const journal = experimental_useRpcQuery({ contract: journalRpc, method: "journal.get", input: { threadId } });
  const { openJournal, tick, tickLabel, pending, error } = useJournalActions(threadId);
  const data = journal.data && "history" in journal.data ? journal.data : undefined;
  const { shown } = nextEntries(data?.entries ?? [], data?.next?.id ?? null, 3);
  const label = journalSummaryLabel(progress);
  return <>
    <CardRow icon="tavern/journal" label={`${progress.done} of ${progress.total} done${progress.blocked ? ` · ${progress.blocked} blocked` : ""}`} title={`${label}. Open the journal`} trailing={<span className="tavern jseg-card-bar"><ProgressBar progress={progress} /></span>} onClick={() => openJournal()} />
    {shown.map(e => (
      <CardRow key={e.id} leading={<span className="tavern jseg-lead"><StatusMark status={e.status} size={14} /></span>} label={e.text} title={`Open “${e.text}” in the journal`} onClick={() => openJournal(e.id)}
        action={<button type="button" className="tavern jseg-tick" disabled={pending || data?.readOnly} aria-label={tickLabel(e)} title={tickLabel(e)} onClick={() => tick(e)}><Glyph name="check" size={13} /></button>} />
    ))}
    {!!(error ?? journal.error) && <div className="tavern"><QueryState error={error ?? journal.error} /></div>}
  </>;
}
