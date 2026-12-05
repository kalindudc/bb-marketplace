import { useEffect, useRef } from "react";
import { motion } from "./motion.ts";

/** The replay gap is drawn afresh each time, so the flicker never ticks like a clock. */
export const HEARTH_GAP_MIN_MS = 18_000;
export const HEARTH_GAP_MAX_MS = 26_000;
export const hearthGap = (random: () => number = Math.random) =>
  HEARTH_GAP_MIN_MS + Math.floor(random() * (HEARTH_GAP_MAX_MS - HEARTH_GAP_MIN_MS));

/** "Hearth lit: 2 at work" or "Hearth unlit: nobody at work". People read this; the mark only shows it. */
export function hearthWords(working: number) {
  return working > 0 ? `Hearth lit: ${working} at work` : "Hearth unlit: nobody at work";
}

// A fireplace: chimney breast under a mantel shelf, with an arched firebox.
const BODY = "M4 9h16v12H4Z";
const MANTEL = "M2.25 5.5h19.5v3.5H2.25Z";
const OPENING = "M7.5 21v-5.75a4.5 4.5 0 0 1 9 0V21Z";

/**
 * The Common room's hearth, in the enamel of the class icons: a slate arch in a brass rim. Lit while any member works, with flames
 * that flicker once on lighting and again at a jittered gap, through the motion coordinator's own hearth budget (so it never takes
 * motion from the party) and never under reduced motion. Unlit, the fire is out and one ember line stays. Lit and unlit differ in
 * shape, not only colour; the words come from `hearthWords` beside it.
 */
export function HearthMark({ lit, size = 16 }: { lit: boolean; size?: number }) {
  const flames = useRef<SVGGElement>(null);
  useEffect(() => {
    if (!lit) return;
    let turn = 0;
    const flicker = () => motion.cue("page", flames.current, "hearth", `hearth:${++turn}`);
    flicker();
    let timer: ReturnType<typeof setTimeout>;
    const next = () => { timer = setTimeout(() => { flicker(); next(); }, hearthGap()); };
    next();
    return () => { clearTimeout(timer); if (flames.current) motion.stop(flames.current, "hearth"); };
  }, [lit]);
  return <svg className={`tv-class-icon tv-enamel-slate tv-hearth-mark${lit ? " tv-hearth-lit" : ""}`} data-lit={lit}
    width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path className="tv-enamel-fill" d={BODY + OPENING} fillRule="evenodd" />
    <path className="tv-enamel-accent" d={MANTEL} />
    <path className="tv-hearth-opening" d={OPENING} />
    {lit ? <g ref={flames} className="tv-hearth-flames">
      <path className="tv-flame tv-flame-side" d="M9.6 20.2c-1.2 0-1.8-.9-1.5-1.9.3-.8.9-1.2 1-2.2.9.8 1.8 1.7 1.7 2.8 0 .8-.5 1.3-1.2 1.3Z" />
      <path className="tv-flame tv-flame-side" d="M14.6 20.2c-.8 0-1.3-.5-1.3-1.2 0-1 .8-1.8 1.4-2.6.3.9.9 1.4 1.1 2.2.2.9-.4 1.6-1.2 1.6Z" />
      <path className="tv-flame" d="M12 20.2c-2.4 0-3.2-1.7-2.6-3.5.4-1.2 1.5-1.9 1.6-3.7 1.6 1.1 3.6 3.1 3.4 5.1-.1 1.3-1 2.1-2.4 2.1Z" />
      <path className="tv-flame-core" d="M12 20.2c-.9 0-1.3-.6-1.1-1.3.2-.6.7-.9.8-1.7.8.6 1.5 1.3 1.4 2.1 0 .5-.4.9-1.1.9Z" />
    </g> : <path className="tv-hearth-ember" d="M9.25 19.75h5.5" />}
    <path className="tv-enamel-rim" d={BODY + MANTEL} />
  </svg>;
}
