import { expect, it, vi } from "vitest";
import { useMinute } from "../../src/ui/surface-clock.ts";

const controller = vi.hoisted(() => ({ stop: undefined as undefined | (() => void) }));
vi.mock("react", () => ({
  useSyncExternalStore: (subscribe: (cb: () => void) => () => void, snapshot: () => number) => {
    controller.stop ??= subscribe(() => {});
    return snapshot();
  },
}));

it("samples the actual timestamp on mount and on each minute tick", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(61_234);
    expect(useMinute()).toBe(61_234);
    vi.advanceTimersByTime(60_000);
    expect(useMinute()).toBe(121_234);
  } finally {
    controller.stop?.();
    controller.stop = undefined;
    vi.useRealTimers();
  }
});
