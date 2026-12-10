import { useRef, type ReactNode } from "react";
import { useLiveMotion } from "../kit/live-motion.ts";
import { motion } from "../kit/motion.ts";
import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import type { QuestId } from "../../core/ids.ts";
import { checkedBy, earlierCheck } from "../../core/completion-evidence.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { KEEPER_NOTE_OWNER } from "../../core/notes.ts";
import { surfacesRpc, type DecisionRow, type QuestView } from "../../core/surfaces-rpc.ts";
import { decisionTime } from "../ask-card.tsx";
import { NoteBody } from "../thread/member-notes.tsx";
import { useViewValue } from "../view-state.ts";
import { Fold } from "./quest-pane.tsx";

export function KeeperChange({ change, now }: { change?: { line: string; at?: number } | null; now: number }) {
  if (!change?.line || change.at === undefined || now - change.at >= 86_400_000) return null;
  return <p className="m">{change.line}</p>;
}

function Time({ at }: { at: number }) {
  const date = new Date(at);
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{decisionTime(at)}</time>;
}

function CriterionEvidence({ id, children }: { id: string; children: ReactNode }) {
  const [open, setOpen] = useViewValue<boolean>(`criterion:${id}`, false);
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Evidence</summary>
    <p>{children}</p>
  </details>;
}

export function DoneWhen({ plan, progress, outcome }: Pick<QuestView, "plan" | "progress" | "outcome">) {
  const closing = outcome && outcome.kind !== "latest" ? outcome : undefined;
  const items = closing?.criteria ?? plan.doneWhen.map(row => ({ ...row, met: undefined }));
  if (!items.length) return <span className="m">{closing ? "No done-when criteria." : "No completion criteria yet."}</span>;
  const evidence = new Map(progress?.doneWhen.map(row => [row.id, row]));
  return <ul className="tv-criteria" role="list">{items.map(({ id, text, met: recorded }) => {
    const { backing, evidenceText } = evidence.get(id) ?? {};
    const met = recorded ?? !!backing;
    const verdict = met && backing?.kind === "verdict" ? backing : null;
    const earlier = verdict && earlierCheck(verdict, "Met");
    const current = met && !earlier;
    const url = backing?.kind === "work" && backing.url && /^https?:\/\//i.test(backing.url) ? backing.url : null;
    return <li key={id}>
      <span aria-hidden="true" className={current ? "tv-state-success" : "m"}>{current ? "✓" : "○"}</span>
      <div>
        <span data-content>{text}</span> <span className="m">· {earlier || (met ? "Met" : "Not met")}</span>
        {verdict && <p className="m">{checkedBy(verdict, "Checked")}.</p>}
        {met && (!verdict || evidenceText) && <CriterionEvidence id={id}>
          {backing?.kind === "work" ? backing.state === "deployed" ? "Work item deployed." : "Work item merged."
            : !verdict && "Recorded when the quest closed."}
          {evidenceText && ` ${evidenceText}`}
          {url && <> <a href={url} target="_blank" rel="noopener noreferrer">Open work item</a></>}
        </CriterionEvidence>}
      </div>
    </li>;
  })}</ul>;
}

type OutcomeProps = Pick<QuestView, "outcome" | "plan" | "progress"> & {
  standing: { quest: Pick<QuestView["standing"]["quest"], "kind" | "questId"> };
};
export function QuestOutcome({ view, showCriteria = true, live = false, surface = "page" }: {
  view: OutcomeProps; showCriteria?: boolean; live?: boolean; surface?: string;
}) {
  const { outcome, standing: { quest } } = view;
  const root = useRef<HTMLElement>(null);
  const state = outcome?.kind ?? "open";
  useLiveMotion(`${surface}:${quest.questId}`, state, live, before => {
    if ((before === "open" || before === "latest") && state === "closed") motion.cue(surface, root.current, "close", quest.questId);
  });
  if (outcome && outcome.kind !== "latest") return <section ref={root} className="tv-surface-section tv-quest-record" aria-label="Quest outcome" data-motion-close-fold>
    <header className="tv-record-meta"><h2>{outcome.kind === "dropped" ? "Dropped" : quest.kind === "outpost" ? "Retired" : "Closed"}</h2>
      <span className="m">{outcome.at !== null && <Time at={outcome.at} />}
        {outcome.at !== null && outcome.decidedBy && " · "}{outcome.decidedBy}</span>
    </header>
    <p data-content>{outcome.summary ?? "No close summary was recorded."}</p>
    {outcome.notDone && <p data-content><strong>Not done:</strong> {outcome.notDone}</p>}
    {showCriteria && (outcome.criteria.length > 0 || view.plan.doneWhen.length > 0) && <div className="tv-done-when"><strong>Done when</strong><DoneWhen {...view} /></div>}
    {outcome.note && <Fold title="Read close note"><NoteBody note={{ questId: quest.questId, owner: KEEPER_NOTE_OWNER, key: "close" }} plain /></Fold>}
  </section>;
  if (!outcome && (quest.kind !== "quest" || !showCriteria)) return null;
  return <section className="tv-surface-section tv-quest-record" aria-label={outcome ? "Latest Keeper summary" : "Done when"}>
    {outcome && <><header className="tv-record-meta"><h2>Latest from {outcome.keeper}</h2><Time at={outcome.at} /></header>
      <p data-content>{outcome.summary}</p></>}
    {showCriteria && quest.kind === "quest" && <div className="tv-done-when"><strong>Done when</strong><DoneWhen {...view} /></div>}
  </section>;
}

const status = { alone: "Held act", answered: "Answered", withdrawn: "Withdrawn" };
export function DecisionRows({ rows }: { rows: readonly DecisionRow[] }) {
  return <ul className="tv-records">{rows.map(row => <li key={row.id}>
    <span className="tv-record-meta"><strong>{status[row.status]}</strong><Time at={row.at} /></span>
    <span data-content>{row.question}</span>
    {row.result && <span className="tv-record-text" data-content>{row.result}</span>}
    {row.note && <span className="tv-record-text m" data-content>{row.note}</span>}
    {(row.by || row.surface) && <span className="m">{[row.by, row.surface].filter(Boolean).join(" · ")}</span>}
  </li>)}</ul>;
}

export function QuestDecisions({ questId }: { questId: QuestId }) {
  const [offset, setOffset] = useViewValue<number>("decision-offset", 0);
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.decisions", input: { questId, offset } });
  if (error) return <p role="alert">{error.message} <button className="btn" type="button" onClick={refetch}>Retry decisions</button></p>;
  if (!data || (!data.count && !offset)) return null;
  return <div className="tv-quest-record">
    <h3>Past decisions</h3>
    <DecisionRows rows={data.rows} />
    <div className="tv-inline-actions">
      {offset > 0 && <button type="button" className="btn" onClick={() => setOffset(Math.max(0, offset - LEDGER_PAGE_SIZE))}>Newer decisions</button>}
      {data.next !== null && <button type="button" className="btn" onClick={() => setOffset(data.next!)}>Older decisions</button>}
    </div>
  </div>;
}
