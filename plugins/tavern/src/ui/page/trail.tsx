import { useContext, useLayoutEffect, useRef } from "react";
import type { QuestView } from "../../core/surfaces-rpc.ts";
import { trackChanges, useLiveMotion, WorkingThreads } from "../kit/live-motion.ts";
import { motion } from "../kit/motion.ts";

type Step = Pick<QuestView["steps"][number], "id" | "status" | "owner">;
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

export function Trail({ steps, hasAsk, compact = false, live = false, paused = false, motionKey, keeperThreadId, surface = "page" }: {
  steps: readonly Step[]; hasAsk: boolean; compact?: boolean; live?: boolean; paused?: boolean;
  motionKey?: string; keeperThreadId?: string; surface?: string;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const sweeping = useRef(new Map<string, Element>());
  const activeThreads = useContext(WorkingThreads);
  const { parts, counts, notch, grouped } = trailParts(steps, hasAsk);
  const working = new Set<string>();
  if (motionKey && activeThreads && !paused && !hasAsk)
    for (const step of steps) {
      const owner = step.owner ?? keeperThreadId;
      if (step.status === "doing" && owner && activeThreads.has(owner)) working.add(step.id);
    }
  useLayoutEffect(() => {
    for (const [id, el] of sweeping.current) {
      if ((id === "doing" ? working.size > 0 : working.has(id)) && root.current?.contains(el)) continue;
      motion.stop(el, "working");
      sweeping.current.delete(id);
    }
  });
  useLayoutEffect(() => () => {
    for (const el of sweeping.current.values()) motion.stop(el, "working");
    sweeping.current.clear();
  }, [motionKey, surface]);
  useLiveMotion(`${surface}:${motionKey}`, { steps, working }, live && !!motionKey, before => {
    if (!root.current) return;
    const { verified, started } = trackChanges(before.steps, steps, before.working, working);
    if (!verified.length && !started.length) return;
    const bits = new Map(Array.from(root.current.children, el => [el.getAttribute("data-motion-bit"), el]));
    for (const { id } of verified) motion.cue(surface, bits.get(grouped ? "verified" : id), "verified", `${motionKey}:${id}`);
    for (const { id } of started) {
      const key = grouped ? "doing" : id;
      const bit = bits.get(key);
      if (bit && motion.cue(surface, bit, "working", `${motionKey}:${id}`)) sweeping.current.set(key, bit);
    }
  });
  if (!steps.length) return null;
  // The key names only what the trail holds: a zero count draws nothing, so it says nothing.
  const marks = (Object.keys(labels) as Mark[]).filter(mark => counts[mark] > 0);
  const words = marks.map(mark => `${counts[mark]} ${labels[mark]}`).join(", ");
  return <>
    <span ref={root} className={grouped ? "tv-trail tv-trail-grouped" : "tv-trail"} role="img"
      aria-label={`${words}${notch >= 0 ? ", waiting on an ask" : ""}`}>
      {parts.map(({ mark, count }, i) => {
        const key = grouped ? mark : steps[i].id;
        return <span key={key} data-motion-bit={key} className={`tv-trail-bit tv-trail-${mark}${i === notch ? " tv-trail-notch" : ""}`}
          style={grouped ? { flexGrow: count } : undefined} />;
      })}
    </span>
    {!compact && <ul className="tv-trail-key" aria-hidden="true">
      {marks.map(mark => <li key={mark}><span className={`tv-trail-bit tv-trail-${mark}`} />{counts[mark]} {labels[mark]}</li>)}
      {notch >= 0 && <li><span className="tv-trail-notch" />Waiting on an ask</li>}
    </ul>}
  </>;
}
