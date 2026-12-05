import { createContext, useLayoutEffect, useRef, type RefObject } from "react";
import { inView, MotionBaseline, motion } from "./motion.ts";

export const WorkingThreads = createContext<ReadonlySet<string> | null>(null);

export function useLiveMotion<T>(scope: string, value: T, ready: boolean, change: (before: T) => void) {
  const seen = useRef<MotionBaseline<T> | null>(null);
  useLayoutEffect(() => {
    seen.current ??= new MotionBaseline<T>();
    const before = seen.current.update(scope, value, ready);
    if (before !== undefined) change(before);
  });
}

export type Arrival = { id: string | number; at: number };

export function arrivals(before: readonly Arrival[], now: readonly Arrival[]): Arrival[] {
  const known = new Set(before.map(row => row.id));
  const newest = before.reduce((at, row) => Math.max(at, row.at), -Infinity);
  return now.filter(row => !known.has(row.id) && row.at >= newest);
}

export function useArrivalRows(scope: string, root: RefObject<Element | null>, rows: readonly Arrival[], ready: boolean,
  kind: "arrival" | "settle" = "arrival") {
  useLiveMotion(scope, rows, ready, before => {
    const added = arrivals(before, rows);
    if (!added.length || !root.current) return;
    const targets = new Map(Array.from(root.current.querySelectorAll<HTMLElement>("[data-motion-row]"), el => [el.dataset.motionRow, el]));
    const surface = scope.startsWith("thread:") ? scope : "page";
    for (const { id } of added) motion.cue(surface, targets.get(String(id)), kind, `${scope}:${id}`);
  });
}

export function useCloseRows(root: RefObject<Element | null>, rows: readonly { id: string; closed: boolean }[], ready: boolean) {
  useLiveMotion("home-close", rows, ready, before => {
    const previouslyOpen = new Set(before.filter(row => !row.closed).map(row => row.id));
    const closed = rows.filter(row => row.closed && previouslyOpen.has(row.id));
    if (!closed.length || !root.current) return;
    const targets = new Map(Array.from(root.current.querySelectorAll<HTMLElement>("[data-motion-close-row]"), el => [el.dataset.motionCloseRow, el]));
    const fold = root.current.querySelector("[data-motion-close-fold]");
    for (const { id } of closed) {
      const target = targets.get(id);
      motion.cue("page", target && inView(target) ? target : fold, "close", id);
    }
  });
}

type StepState = { id: string; status: string; owner?: string | null };

export function trackChanges(before: readonly StepState[], now: readonly StepState[],
  previousWorking: ReadonlySet<string>, working: ReadonlySet<string>) {
  const known = new Map(before.map(step => [step.id, step.status]));
  return {
    verified: now.filter(step => step.status === "verified" && known.has(step.id) && known.get(step.id) !== "verified"),
    started: now.filter(step => working.has(step.id) && !previousWorking.has(step.id)),
  };
}
