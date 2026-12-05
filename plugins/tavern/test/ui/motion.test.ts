import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arrivals, trackChanges } from "../../src/ui/kit/live-motion.ts";
import { MotionBaseline, OWN_PER_WINDOW_MS, TYPING_HOLD_MS, motion } from "../../src/ui/kit/motion.ts";

function target() {
  const classes = new Set<string>();
  const el = { isConnected: true, classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) } };
  return { el: el as unknown as Element, classes };
}

beforeEach(() => {
  vi.useFakeTimers();
  motion.dispose();
});
afterEach(() => {
  motion.dispose();
  vi.useRealTimers();
});

const cues = ["arrival", "settle", "working", "verified", "close", "feedback", "icon-event", "hearth"] as const;

describe.each(cues)("%s", kind => {
  it("plays only paint-layer classes and removes them after the cue", () => {
    const { el, classes } = target();
    expect(motion.cue("room", el, kind, kind)).toBe(true);
    expect([...classes]).toEqual([`tv-motion-${kind}`]);
    vi.runAllTimers();
    expect(classes.size).toBe(0);
  });

  it("refuses reduced motion, a held ask, and typing; never queues skipped cues", () => {
    const { el, classes } = target();
    motion.setReduced(true);
    expect(motion.cue("room", el, kind, kind)).toBe(false);
    motion.setReduced(false);
    motion.setHeld(true);
    expect(motion.cue("room", el, kind, kind)).toBe(false);
    motion.setHeld(false);
    motion.typed();
    expect(motion.cue("room", el, kind, kind)).toBe(false);
    vi.advanceTimersByTime(TYPING_HOLD_MS);
    expect(classes.size).toBe(0);
  });
});

it("cuts an in-progress sweep for idle, pause, a held ask or a hidden window", () => {
  const { el, classes } = target();
  expect(motion.cue("room", el, "working", "doing")).toBe(true);
  motion.stop(el, "working");
  expect(classes.size).toBe(0);
  expect(motion.cue("room", el, "working", "another step")).toBe(true);
  motion.setPaused(true);
  expect(classes.size).toBe(0);
  expect(motion.cue("room", el, "working", "paused")).toBe(false);
  motion.setPaused(false);
  expect(motion.cue("room", el, "working", "new step")).toBe(true);
  motion.setHeld(true);
  expect(classes.size).toBe(0);
});

it("caps concurrent cues per surface and avoids replaying the same target", () => {
  const nodes = Array.from({ length: 4 }, target);
  expect(nodes.map(({ el }, i) => motion.cue("room", el, "arrival", `${i}`))).toEqual([true, true, true, false]);
  vi.runAllTimers();
  expect(motion.cue("room", nodes[0].el, "arrival", "0")).toBe(false);
});

it("takes the first settled read as a baseline and does not replay on scope change", () => {
  const seen = new MotionBaseline<readonly string[]>();
  expect(seen.update("room", ["cached"], false)).toBeUndefined();
  expect(seen.update("room", ["first"], true)).toBeUndefined();
  expect(seen.update("room", ["first", "later"], true)).toEqual(["first"]);
  expect(seen.update("home", ["elsewhere"], true)).toBeUndefined();
  expect(seen.update("home", ["elsewhere"], true)).toEqual(["elsewhere"]);
});

it("lights new arrivals, not older rows exposed by the latest row leaving", () => {
  expect(arrivals([{ at: 10, id: "existing" }], [
    { at: 5, id: "earlier" }, { at: 11, id: "new" },
  ]).map(row => row.id)).toEqual(["new"]);
});

it("distinguishes newly working steps and real verification from already settled state", () => {
  const before = [{ id: "first", status: "doing" }, { id: "second", status: "done" }, { id: "third", status: "verified" }];
  const now = [{ id: "first", status: "doing" }, { id: "second", status: "verified" },
    { id: "third", status: "verified" }, { id: "restored", status: "verified" }];
  const { verified, started } = trackChanges(before, now, new Set(), new Set(["first"]));
  expect(verified.map(step => step.id)).toEqual(["second"]);
  expect(started.map(step => step.id)).toEqual(["first"]);
  expect(trackChanges(now, now, new Set(["first"]), new Set()).started).toEqual([]);
});

it("gives the hearth its own budget: it plays when the party's budget is spent and stops at its own", () => {
  const { el } = target();
  expect(motion.cue("room", el, "working", "first")).toBe(true);
  vi.advanceTimersByTime(3000);
  expect(motion.cue("room", el, "working", "second")).toBe(false);
  const hearth = target();
  const played = [1, 2, 3].map(turn => {
    const ok = motion.cue("room", hearth.el, "hearth", `hearth:${turn}`);
    vi.advanceTimersByTime(1600);
    return ok;
  });
  expect(OWN_PER_WINDOW_MS).toBeLessThan(3 * 1500);
  expect(played).toEqual([true, true, false]);
});
