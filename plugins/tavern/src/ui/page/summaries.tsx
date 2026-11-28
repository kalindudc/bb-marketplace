import { experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { rpcContract, type BoardQuestDetail } from "../../shared/contract";
import { attentionNotes, attentionView } from "../../shared/attention";
import type { SummaryEntry, SummaryView } from "../../shared/schema";
import { Glyph, plural, QueryState, TimeAgo } from "../kit";
import { SummaryCard } from "../kit/summary-card";
import { PageButton, Section } from "./common";
import { AnswerResults, AnswerSearchForm, UnansweredMessages } from "./answers";
import { RecordFold } from "./quest-record";

const SummaryVisit = createContext<(id: string) => void>(() => {});

function useSummaryVisit(questId: string) {
  const seen = experimental_useRpcMutation({ contract: rpcContract, method: "markSummariesSeen" });
  const send = useRef(seen.mutate);
  const visit = useRef<{ ids: Set<string>; sent: Set<string> } | null>(null);
  useEffect(() => { send.current = seen.mutate; }, [seen.mutate]);
  useLayoutEffect(() => {
    const current = { ids: new Set<string>(), sent: new Set<string>() };
    visit.current = current;
    const flush = () => {
      const ids = [...current.ids].filter(id => !current.sent.has(id));
      for (let i = 0; i < ids.length; i += 200) {
        const batch = ids.slice(i, i + 200);
        batch.forEach(id => current.sent.add(id));
        void send.current({ boardQuestId: questId, ids: batch }).catch(error => {
          batch.forEach(id => current.sent.delete(id));
          console.warn("Could not acknowledge Tavern summaries", error);
        });
      }
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      if (visit.current === current) visit.current = null;
      queueMicrotask(() => { if (visit.current === null) flush(); });
    };
  }, [questId]);
  return useCallback((id: string) => { if (document.visibilityState !== "hidden") visit.current?.ids.add(id); }, []);
}

type View = { detail: BoardQuestDetail; focusId?: string; focusRequest?: object; tale?: boolean; onAsk?: (id: string) => void; onHandBack?: (id: string) => void };
function ReadSummary({ summary, detail, focusId, focusRequest, tale, onAsk, onHandBack }: View & { summary: SummaryView }) {
  const ref = useRef<HTMLDivElement>(null);
  const visit = useContext(SummaryVisit);
  useEffect(() => { if (!summary.seen && summary.correctedBy === null) visit(summary.id); }, [summary.id, summary.seen, summary.correctedBy, visit]);
  const request = summary.request;
  const recordedAsk = request && detail.asks.find(ask => ask.id === request.id);
  const handBack = request && attentionNotes(attentionView(detail.attention)).some(note => note.id === request.id);
  const action = recordedAsk && onAsk ? <button type="button" className="lnk-btn act" onClick={() => onAsk(recordedAsk.id)}>Open ask or receipt</button>
    : handBack && request && onHandBack ? <button type="button" className="lnk-btn act" onClick={() => onHandBack(request.id)}>Open hand-back</button> : undefined;
  useEffect(() => {
    if (focusId !== summary.id) return;
    const card = ref.current?.querySelector("article");
    const frame = requestAnimationFrame(() => { card?.scrollIntoView?.({ block: "start" }); card?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [focusId, focusRequest, summary.id]);
  return <div ref={ref}><SummaryCard summary={summary} document={detail.summaryDocument} history={tale} requestAction={action}>
    {summary.supersedes && <SummaryFold detail={detail} id={summary.supersedes} title={summary.previousTitle ?? detail.summaries?.find(item => item.id === summary.supersedes)?.title ?? "Earlier answer"} corrected focusId={focusId} focusRequest={focusRequest} tale={tale} onAsk={onAsk} onHandBack={onHandBack} />}
  </SummaryCard></div>;
}

function DeferredSummary({ id, detail, focusId, focusRequest, tale, onAsk, onHandBack }: View & { id: string }) {
  const query = experimental_useRpcQuery({ contract: rpcContract, method: "summary", input: { id, threadId: detail.quest.keeperThreadId } });
  const summary = query.data?.summary;
  if (summary?.boardQuestId === detail.quest.id) return <ReadSummary summary={summary} detail={detail} focusId={focusId} focusRequest={focusRequest} tale={tale} onAsk={onAsk} onHandBack={onHandBack} />;
  if (query.data) return <p className="m">This answer is no longer available on this quest.</p>;
  return <QueryState label="the Keeper’s answer" error={query.error} loading={query.isLoading} retry={() => void query.refetch()} />;
}

function SummaryFold({ id, title, detail, focusId, focusRequest, tale, corrected, at, revealId, inline, onAsk, onHandBack }: View & { id: string; title: string; corrected?: boolean; at?: number; revealId?: string; inline?: SummaryView }) {
  const reveal = focusId === id || focusId !== undefined && focusId === revealId;
  const [open, setOpen] = useState(reveal);
  useEffect(() => { if (reveal) setOpen(true); }, [reveal, focusRequest]);
  return <details className="tv-sum-fold" open={open}>
    <summary onClick={event => { event.preventDefault(); setOpen(!open); }}><Glyph name="chevron" size={12} /><span data-content>{title}</span>{corrected ? <span className="m">Replaced</span> : at !== undefined && <TimeAgo at={at} />}</summary>
    {open && (inline ? <ReadSummary summary={inline} detail={detail} focusId={focusId} focusRequest={focusRequest} tale={tale} onAsk={onAsk} onHandBack={onHandBack} /> : <DeferredSummary id={id} detail={detail} focusId={focusId} focusRequest={focusRequest} tale={tale} onAsk={onAsk} onHandBack={onHandBack} />)}
  </details>;
}

function SummaryHistory({ detail, focusId, focusRequest, tale, onAsk, onHandBack, query = "", onSearch = () => {} }: View & { query?: string; onSearch?: (query: string) => void }) {
  const older = experimental_useRpcMutation({ contract: rpcContract, method: "olderSummaries" });
  const [pages, setPages] = useState<{ entries: SummaryEntry[]; nextCursor: string | null }>();
  const entries = new Map((pages?.entries ?? []).map(item => [item.id, item]));
  for (const item of detail.summaries ?? []) entries.set(item.id, item);
  const superseded = new Set([...entries.values()].flatMap(item => item.supersedes ? [item.supersedes] : []));
  const current = [...entries.values()].filter(item => item.correctedBy === null && !superseded.has(item.id));
  current.sort((a, b) => (b.order ?? b.createdAt) - (a.order ?? a.createdAt));
  if (tale) current.reverse();
  const totals = detail.summaryCounts ?? { current: current.length };
  const cursor = pages ? pages.nextCursor : detail.summariesNextCursor;
  const left = Math.max(0, totals.current - current.length);
  const linkedOutsideList = focusId && !current.some(item => item.id === focusId || item.supersedes === focusId);
  if (tale && !current.length && !linkedOutsideList) return null;
  const load = () => {
    if (!cursor) return;
    void older.mutate({ boardQuestId: detail.quest.id, beforeId: cursor }).then(page => setPages(previous => ({ entries: [...(previous?.entries ?? []), ...page.summaries], nextCursor: page.nextCursor }))).catch(() => { /* The mutation error is shown next to the control. */ });
  };
  const contents = <>
    {!tale && <div className="tv-rec-tools"><PageButton className="btn sm ghost" path="answers">Search all answers</PageButton><AnswerSearchForm query={query} onSearch={onSearch} scoped /></div>}
    {query ? <AnswerResults key={query} query={query} questId={detail.quest.id} onOpen={() => onSearch("")} /> : <>
      {!tale && !current.length && !linkedOutsideList && <p className="tv-empty" data-empty>No answers recorded for this quest yet.</p>}
      {linkedOutsideList && <DeferredSummary id={focusId} detail={detail} focusId={focusId} focusRequest={focusRequest} tale={tale} onAsk={onAsk} onHandBack={onHandBack} />}
      {tale && cursor && left > 0 && <button type="button" className="btn sm tv-sum-more" disabled={older.isPending} onClick={load}>Show {left} older</button>}
      <ol className="tv-sums">{current.map(summary => {
        const inline = summary.body !== undefined && summary.links !== undefined ? { ...summary, body: summary.body, links: summary.links } : undefined;
        return <li key={summary.id}>{tale && inline ? <ReadSummary summary={inline} detail={detail} tale /> : <SummaryFold detail={detail} id={summary.id} title={summary.title} at={summary.createdAt} focusId={focusId} focusRequest={focusRequest} revealId={summary.supersedes} inline={inline} tale={tale} onAsk={onAsk} onHandBack={onHandBack} />}</li>;
      })}</ol>
      {!tale && cursor && left > 0 && <button type="button" className="btn sm tv-sum-more" disabled={older.isPending} onClick={load}>Show {left} older</button>}
      <QueryState error={older.error} />
    </>}
    {!tale && <RecordFold id="quest.unlinked-messages" title="Messages without a linked answer" open={false} nested><UnansweredMessages questId={detail.quest.id} /></RecordFold>}
  </>;
  return tale ? <Section title="Along the way" count={plural(totals.current, "answer")} className="tv-card tv-sum-sec">{contents}</Section> : <div className="tv-sum-sec" id="quest-answers">{contents}</div>;
}

export function TaleSummaries({ detail }: { detail: BoardQuestDetail }) {
  return <SummaryHistory key={detail.quest.id} detail={detail} tale />;
}

export function QuestSummaries({ detail, focusId, focusRequest, onAsk, onHandBack }: View) {
  const [query, setQuery] = useState("");
  useEffect(() => { if (focusId) setQuery(""); }, [focusId, focusRequest]);
  const visit = useSummaryVisit(detail.quest.id);
  return <SummaryVisit.Provider value={visit}><SummaryHistory key={detail.quest.id} detail={detail} focusId={focusId} focusRequest={focusRequest} query={query} onSearch={setQuery} onAsk={onAsk} onHandBack={onHandBack} /></SummaryVisit.Provider>;
}

export function usePhaseVisit(id: string | undefined) {
  const phaseSeen = experimental_useRpcMutation({ contract: rpcContract, method: "markVisitSeen" });
  const sentChange = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!id || sentChange.current === id) return;
    sentChange.current = id;
    void phaseSeen.mutate({ summaryIds: [], changeIds: [id] }).catch(error => { sentChange.current = undefined; console.warn("Could not acknowledge Tavern quest change", error); });
  }, [id, phaseSeen.mutate]);
}
