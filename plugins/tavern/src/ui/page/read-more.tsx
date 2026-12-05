import { useEffect, useId, useRef, useState } from "react";
import { useViewValue } from "../view-state.ts";

export function ReadMore({ text, viewKey, label, source = false }: { text: string; viewKey: string; label?: string; source?: boolean }) {
  const [open, setOpen] = useViewValue<boolean>(viewKey, false);
  const [clamped, setClamped] = useState(false);
  const body = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useEffect(() => {
    const node = body.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setClamped(node.scrollHeight > node.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);
  return <div className="tv-goal">
    <p ref={body} id={id} className={open ? "tv-goal-text" : "tv-goal-text tv-goal-clamped"} data-content data-source={source ? "true" : undefined}>{text}</p>
    {(clamped || open) && <button type="button" className="lnk tv-goal-more" aria-expanded={open} aria-controls={id}
      aria-label={label ? `Show ${open ? "less" : "more"} of ${label}` : undefined}
      onClick={() => setOpen(!open)}>{open ? "less" : "more"}</button>}
  </div>;
}
