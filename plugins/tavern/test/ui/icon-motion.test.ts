import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultSettings, filterSettings, listSettings, SETTINGS_CATALOG } from "../../src/core/settings.ts";
import { IconEvent, IconSheen } from "../../src/ui/kit/icon-motion.ts";
import { motion } from "../../src/ui/kit/motion.ts";

function target() {
  const names = new Set<string>();
  const animation = { cancel: vi.fn() };
  const animate = vi.fn(() => animation);
  const el = { animate, isConnected: true, classList: { add: (name: string) => names.add(name), remove: (name: string) => names.delete(name) } };
  return { el: el as unknown as SVGRectElement, names, animate, animation };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }); motion.dispose(); });
afterEach(() => { motion.dispose(); vi.useRealTimers(); });

it("finds the sheen setting by label, help and key and accepts 0 as off", () => {
  const settings = defaultSettings();
  expect(settings.iconSheenSeconds).toBe(9);
  for (const term of ["Icon sheen interval", "glint", "iconSheenSeconds"]) {
    expect(filterSettings(listSettings(settings), term, false).map(row => row.key)).toContain("iconSheenSeconds");
  }
  expect(SETTINGS_CATALOG.iconSheenSeconds.schema.parse(0)).toBe(0);
  expect(SETTINGS_CATALOG.iconSheenSeconds.schema.safeParse(-1).success).toBe(false);
});

it("staggers the icons, stops existing glints when off and never starts new ones at 0", () => {
  const first = target(), second = target();
  const sheen = new IconSheen();
  sheen.track(first.el);
  sheen.track(second.el);
  sheen.setSeconds(9);
  sheen.setVisible(true);
  vi.advanceTimersByTime(5000);
  expect(first.animate.mock.calls.length + second.animate.mock.calls.length).toBe(1);
  vi.advanceTimersByTime(4000);
  expect(first.animate).toHaveBeenCalledOnce();
  expect(second.animate).toHaveBeenCalledOnce();
  expect(first.animate.mock.calls[0]).toEqual([expect.anything(), expect.objectContaining({ duration: 1800 })]);
  sheen.setSeconds(0);
  expect(second.animation.cancel).toHaveBeenCalled();
  vi.advanceTimersByTime(18000);
  expect(first.animate).toHaveBeenCalledOnce();
  expect(second.animate).toHaveBeenCalledOnce();
});

it.each(["hidden", "reduced motion"])("does not play ambient glints while %s", condition => {
  const icon = target();
  const sheen = new IconSheen();
  sheen.setSeconds(9);
  sheen.setVisible(condition !== "hidden");
  sheen.setReduced(condition === "reduced motion");
  sheen.track(icon.el);
  vi.advanceTimersByTime(18000);
  expect(icon.animate).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("baselines on load and plays a single distinct cue for each changed state", () => {
  const icon = target();
  const add = vi.spyOn(icon.el.classList, "add");
  const event = new IconEvent();
  const update = (value: string, ready = true) => event.update(icon.el, "page", "crest", "quest", value, ready);
  update("cached", false);
  update("idle");
  expect(add).not.toHaveBeenCalled();
  for (const value of ["one ask", "working", "verified", "failed", "working"]) {
    update(value);
    expect(icon.names).toEqual(new Set(["tv-motion-icon-event"]));
    vi.advanceTimersByTime(499);
    expect(icon.names.size).toBe(0);
    update(value);
  }
  expect(add).toHaveBeenCalledTimes(5);
});

it("does not replay an icon change skipped for reduced motion or typing", () => {
  const icon = target();
  const event = new IconEvent();
  const update = (value: string) => event.update(icon.el, "thread:fixture", "member", "worker", value, true);
  update("idle");
  motion.setReduced(true);
  update("working");
  motion.setReduced(false);
  update("working");
  motion.typed();
  update("verified");
  vi.advanceTimersByTime(2000);
  update("verified");
  expect(icon.names.size).toBe(0);
  update("failed");
  expect(icon.names.size).toBe(1);
});
