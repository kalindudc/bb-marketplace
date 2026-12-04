import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { readRemembered, writeRemembered } from "./remember";
import "./skeleton.css";

/** How long a load may take before its skeleton shows. A faster load shows nothing; the space is held from the first frame either way. */
export const SKELETON_DELAY_MS = 150;
const MAX_ROWS = 8;

/** True once `loading` has lasted `delay`; false again as soon as it ends. The only skeleton timer in Tavern. */
export function useSkeletonDelay(loading: boolean, delay = SKELETON_DELAY_MS) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!loading) { setLate(false); return; }
    const timer = setTimeout(() => setLate(true), delay);
    return () => clearTimeout(timer);
  }, [loading, delay]);
  return loading && late;
}

/**
 * How many rows a list's skeleton draws: the count this device last saw there (0 to 8), else `fallback`. Pass `current` once the
 * data has arrived and it is remembered for next time.
 */
export function useSkeletonCount(key: string, current?: number, fallback = 2) {
  const [seen] = useState(() => { const v = readRemembered<number>(key); return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(MAX_ROWS, Math.round(v))) : fallback; });
  useEffect(() => { if (current !== undefined) rememberCount(key, current); }, [key, current]);
  return seen;
}
export function rememberCount(key: string, n: number) { writeRemembered(key, Math.max(0, Math.min(MAX_ROWS, Math.round(n)))); }

/**
 * Loading and failure for one fetch. An error shows the problem with Retry. While loading, `skeleton` holds its space at once and
 * shows at `SKELETON_DELAY_MS`, inside a busy region that names what is coming; a surface without a skeleton still says
 * "Loading Tavern…". After the data arrives the surface draws itself in the same place, so nothing on screen moves.
 */
export function QueryState({ error, loading, retry, skeleton, label }: { error: unknown; loading?: boolean; retry?: () => void; skeleton?: ReactNode; label?: string }) {
  const late = useSkeletonDelay(!!loading && !error && skeleton != null);
  if (error) return <div className="problem" role="alert"><span>{error instanceof Error ? error.message : String(error)}</span>{retry && <button type="button" className="btn sm" onClick={retry}>Retry</button>}</div>;
  if (!loading) return null;
  if (skeleton == null) return <p className="loading m" role="status">Loading Tavern…</p>;
  return <Skeleton label={label} shown={late}>{skeleton}</Skeleton>;
}

/** A skeleton region: busy for assistive technology, with one status line; the shapes themselves are hidden from it and hold no text. */
export function Skeleton({ label = "Tavern", shown = true, children, className = "" }: { label?: string; shown?: boolean; children: ReactNode; className?: string }) {
  return <div className={`sk-region ${className}`} aria-busy="true" data-skeleton={shown ? "shown" : "held"}>
    <span className="sk-sr" role="status">{shown ? `Loading ${label}` : ""}</span>
    <div className="sk" aria-hidden="true">{children}</div>
  </div>;
}

type Len = number | string;
const len = (v: Len) => typeof v === "number" ? `${v}px` : v;
const WIDTHS = ["92%", "84%", "64%", "88%", "72%", "58%"];
/** Line widths for `n` lines of running text: varied but fixed, so nothing changes between renders. */
export const skWidths = (n: number) => Array.from({ length: n }, (_, i) => i === n - 1 && n > 1 ? "46%" : WIDTHS[i % WIDTHS.length]!);

/** One line of text: as tall as a line of the text it stands in for (it takes the font and line height of where it sits). */
export function SkLine({ w = "100%", className = "" }: { w?: Len; className?: string }) {
  return <span className={`sk-l ${className}`} style={{ "--sk-w": len(w) } as CSSProperties} />;
}
export function SkBlock({ w = "100%", h, className = "" }: { w?: Len; h: Len; className?: string }) {
  return <span className={`sk-b ${className}`} style={{ "--sk-w": len(w), "--sk-h": len(h) } as CSSProperties} />;
}
/** Crests and glyphs are SVGs, as the real ones are, so every rule that keys on an icon (optical centring, sizes) treats both alike. */
export function SkGlyph({ size = 13 }: { size?: number }) {
  return <svg className="sk-glyph" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="3" width="18" height="18" /></svg>;
}
export function SkSegmented({ count = 3 }: { count?: number }) {
  return <div className="segc sk-segc">{Array.from({ length: count }, (_, i) => <span key={i} className="seg"><SkLine w={i === 0 ? "5ch" : "7ch"} /></span>)}</div>;
}

/** `DecidedForYou`: its heading and `rows` decisions, each with Undo (and OK when `seenable`) at their real widths. */
