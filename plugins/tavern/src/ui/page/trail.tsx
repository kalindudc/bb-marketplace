import type { QuestView } from "../../core/surfaces-rpc.ts";

type Step = Pick<QuestView["steps"][number], "id" | "status">;
type Mark = "verified" | "claimed" | "open";
const markOf = (step: Step): Mark => step.status === "verified" ? "verified" : step.status === "done" ? "claimed" : "open";
export function trailParts(steps: readonly Step[], hasAsk: boolean) {
  const counts = { verified: 0, claimed: 0, open: 0 };
  const stepParts = steps.map(step => {
    const mark = markOf(step);
    counts[mark]++;
    return { mark, count: 1 };
  });
  const current = steps.findIndex(step => step.status === "doing");
  const next = current >= 0 ? current : stepParts.findIndex(part => part.mark === "open");
  const grouped = steps.length > 20;
  const parts = grouped ? (Object.keys(counts) as Mark[]).flatMap(mark => counts[mark] ? [{ mark, count: counts[mark] }] : []) : stepParts;
  const notch = hasAsk && next >= 0 ? grouped ? parts.findIndex(part => part.mark === "open") : next : -1;
  return { parts, counts, notch };
}

export function Trail({ steps, hasAsk }: { steps: readonly Step[]; hasAsk: boolean }) {
  if (!steps.length) return <p className="tv-surface-empty">No journal steps yet.</p>;
  const { parts, counts, notch } = trailParts(steps, hasAsk);
  const words = `${counts.verified} verified, ${counts.claimed} Keeper says done, ${counts.open} open${notch >= 0 ? ", waiting on an ask" : ""}`;
  return <>
    <div className="tv-trail" role="img" aria-label={words}>
      {parts.map(({ mark, count }, i) => <span key={i} className={`tv-trail-bit tv-trail-${mark}${i === notch ? " tv-trail-notch" : ""}`}
        style={{ flexGrow: count }} />)}
    </div>
    <p className="tv-trail-key" aria-hidden="true">
      <span>■ {counts.verified} verified</span><span>▨ {counts.claimed} Keeper says done</span><span>□ {counts.open} open</span>
      {notch >= 0 && <span>◆ waiting on an ask</span>}
    </p>
  </>;
}
