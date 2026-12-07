import { useLayoutEffect, useRef } from "react";

export function pickFitStep(widths: readonly number[], available: number) {
  const index = widths.findIndex(width => width <= available);
  return index < 0 || widths[index] === widths.at(-1) ? widths.length : index + 1;
}

export function useFitStep(contentKey: string) {
  const root = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = root.current;
    if (!button) return;
    // bb may wrap each segment in a display: contents element. Observe the flex row too so we notice room returning while clamped.
    let parent = button.parentElement;
    while (parent && getComputedStyle(parent).display === "contents") parent = parent.parentElement;
    let widths: number[];
    const fit = () => {
      button.style.removeProperty("--tv-clamp");
      const step = pickFitStep(widths, button.getBoundingClientRect().width);
      button.dataset.step = String(step);
      button.style.setProperty("--tv-clamp", `${widths[step - 1]}px`);
    };
    const measure = () => {
      button.dataset.measuring = "";
      widths = [1, 2, 3, 4].map(step => {
        button.dataset.step = String(step);
        return Math.ceil(button.getBoundingClientRect().width);
      });
      delete button.dataset.measuring;
      button.style.setProperty("--tv-full", `${widths[0]}px`);
      button.style.setProperty("--tv-min", `${widths[3]}px`);
      fit();
    };
    measure();
    const observer = new ResizeObserver(fit);
    observer.observe(button);
    if (parent) observer.observe(parent);
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, [contentKey]);
  return root;
}
