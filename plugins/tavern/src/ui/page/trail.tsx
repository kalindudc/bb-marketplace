import type { QuestView } from "../../core/surfaces-rpc.ts";

type Step = Pick<QuestView["steps"][number], "id" | "status">;
const labels = { verified: "seen done", claimed: "Keeper says done", doing: "in progress", blocked: "blocked", open: "to go" } as const;
type Mark = keyof typeof labels;
const markOf = (step: Step): Mark => step.status === "verified" ? "verified" : step.status === "done" ? "claimed"
  : step.status === "doing" || step.status === "blocked" ? step.status : "open";
export function heldStepNumber(steps: readonly Step[]) {
  const doing = steps.findIndex(step => step.status === "doing");
  const next = doing >= 0 ? doing : steps.findIndex(step => markOf(step) === "open" || markOf(step) === "blocked");
  return next >= 0 ? next + 1 : null;
}

export function trailParts(steps: readonly Step[], hasAsk: boolean) {
  const counts = { verified: 0, claimed: 0, doing: 0, blocked: 0, open: 0 };
  const stepParts = steps.map(step => {
    const mark = markOf(step);
    counts[mark]++;
    return { mark, count: 1 };
  });
  const next = (heldStepNumber(steps) ?? 0) - 1;
  const grouped = steps.length > 20;
  const parts = grouped ? (Object.keys(counts) as Mark[]).flatMap(mark => counts[mark] ? [{ mark, count: counts[mark] }] : []) : stepParts;
  const notch = hasAsk && next >= 0 ? grouped ? parts.findIndex(part => part.mark === stepParts[next].mark) : next : -1;
  return { parts, counts, notch, grouped };
}

export function TrailCaption({ verified, claimed, total, compact = false }: { verified: number; claimed: number; total: number; compact?: boolean }) {
  return <span title="Verified and claimed steps">
    <span className="tv-trail-caption" aria-hidden="true">
      <span className="tv-trail-pair">{verified} <span>✓</span></span>
      <span className="tv-trail-pair">{claimed} <span>○</span></span>
      <span>of {total}{!compact && (total === 1 ? " step" : " steps")}</span>
    </span>
    <span className="sr">{verified} verified, {claimed} Keeper says done, {total} total steps</span>
  </span>;
}

export function Trail({ steps, hasAsk, compact = false }: { steps: readonly Step[]; hasAsk: boolean; compact?: boolean }) {
  if (!steps.length) return null;
  const { parts, counts, notch, grouped } = trailParts(steps, hasAsk);
  const marks = (Object.keys(labels) as Mark[]).filter(mark => mark !== "blocked" || counts.blocked > 0);
  const words = marks.map(mark => `${counts[mark]} ${labels[mark]}`).join(", ");
  return <>
    <span className={grouped ? "tv-trail tv-trail-grouped" : "tv-trail"} role="img"
      aria-label={`${words}${notch >= 0 ? ", waiting on an ask" : ""}`}>
      {parts.map(({ mark, count }, i) => <span key={i} className={`tv-trail-bit tv-trail-${mark}${i === notch ? " tv-trail-notch" : ""}`}
        style={grouped ? { flexGrow: count } : undefined} />)}
    </span>
    {!compact && <ul className="tv-trail-key" aria-hidden="true">
      {marks.map(mark => <li key={mark}><span className={`tv-trail-bit tv-trail-${mark}`} />{counts[mark]} {labels[mark]}</li>)}
      {notch >= 0 && <li><span className="tv-trail-notch" />Waiting on an ask</li>}
    </ul>}
  </>;
}
