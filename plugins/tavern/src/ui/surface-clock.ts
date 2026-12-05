import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let clock: ReturnType<typeof setInterval> | undefined;
let time = Date.now();
const snapshot = () => time;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!clock) {
    time = Date.now();
    clock = setInterval(() => {
      time = Date.now();
      listeners.forEach(notify => notify());
    }, 60_000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(clock);
      clock = undefined;
    }
  };
}

export const useMinute = () => useSyncExternalStore(subscribe, snapshot, snapshot);
