import { createContext, useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";

type Value = string | number | boolean;

export const ViewScope = createContext("");

export function readViewValue<T extends Value>(scope: string, id: string, initial: T): T {
  if (!scope) return initial;
  try {
    const saved = globalThis.sessionStorage?.getItem(`${scope}:${id}`);
    const value: unknown = saved == null ? undefined : JSON.parse(saved);
    return typeof value === typeof initial ? value as T : initial;
  } catch {
    return initial;
  }
}

export function writeViewValue(scope: string, id: string, value: Value) {
  if (!scope) return;
  try { globalThis.sessionStorage?.setItem(`${scope}:${id}`, JSON.stringify(value)); }
  catch { /* The view still works when session storage is unavailable. */ }
}

export function useViewValue<T extends Value>(id: string, initial: T, forceInitial = false) {
  const scope = useContext(ViewScope);
  const [value, setValue] = useState(() => forceInitial ? initial : readViewValue(scope, id, initial));
  return [value, (next: T) => { setValue(next); writeViewValue(scope, id, next); }] as const;
}

export function useViewScroll(ref: RefObject<HTMLElement | null>, scope: string, ready: boolean, focusTarget: boolean) {
  const restoring = useRef(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !ready) return;
    const top = focusTarget ? 0 : readViewValue(scope, "scroll", 0);
    const settle = () => { restoring.current = false; observer?.disconnect(); };
    const restore = () => {
      if (!restoring.current) return;
      node.scrollTop = top;
      if (node.scrollTop >= top) settle();
    };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(restore);
    restoring.current = true;
    restore();
    // Nested folds can load after the page query. Wait for their layout, unless the user takes over.
    if (restoring.current && node.firstElementChild && observer) observer.observe(node.firstElementChild);
    else settle();
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const event of events) node.addEventListener(event, settle, { passive: true });
    return () => { settle(); for (const event of events) node.removeEventListener(event, settle); };
  }, [scope, ready, focusTarget, ref]);
  return (top: number) => { if (ready && !restoring.current) writeViewValue(scope, "scroll", top); };
}
