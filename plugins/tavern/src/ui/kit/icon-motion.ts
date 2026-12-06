import { MotionBaseline, motion } from "./motion.ts";

export type IconChange = { identity: string; state: string; surface?: string; ready?: boolean };

export class IconEvent {
  private readonly seen = new MotionBaseline<string>();
  private revision = 0;

  update(target: SVGElement | null, surface: string, instance: string, identity: string, state: string, ready: boolean) {
    const before = this.seen.update(identity, state, ready);
    if (before !== undefined && before !== state) {
      motion.cue(surface, target, "icon-event", `${instance}:${++this.revision}`);
    }
  }
}

type Band = { phase: number; next: number; playing?: Animation };
const DRIFT = (Math.sqrt(5) - 1) / 2;
// Slow enough to read as light passing over enamel, not a flash.
const SWEEP = 1800;

export class IconSheen {
  private readonly bands = new Map<SVGRectElement, Band>();
  private timer?: ReturnType<typeof setTimeout>;
  private interval = 0;
  private visible = false;
  private reduced = false;
  private index = 0;

  readonly track = (element: SVGRectElement | null) => {
    if (!element) return;
    const phase = ((++this.index * DRIFT) % 1);
    const band = { phase, next: performance.now() + phase * this.interval };
    this.bands.set(element, band);
    this.schedule();
    return () => {
      this.bands.get(element)?.playing?.cancel();
      this.bands.delete(element);
      this.schedule();
    };
  };

  activate(doc: Document) {
    const reduced = doc.defaultView?.matchMedia("(prefers-reduced-motion: reduce)");
    const visibility = () => this.setVisible(!doc.hidden);
    const preference = () => this.setReduced(reduced?.matches ?? false);
    preference();
    visibility();
    doc.addEventListener("visibilitychange", visibility);
    reduced?.addEventListener("change", preference);
    return () => {
      this.setVisible(false);
      doc.removeEventListener("visibilitychange", visibility);
      reduced?.removeEventListener("change", preference);
    };
  }

  setSeconds(seconds: number) {
    const interval = seconds * 1000;
    if (interval === this.interval) return;
    this.interval = interval;
    this.reset();
  }

  setVisible(value: boolean) {
    if (value === this.visible) return;
    this.visible = value;
    this.reset();
  }

  setReduced(value: boolean) {
    if (value === this.reduced) return;
    this.reduced = value;
    this.reset();
  }

  private reset() {
    const now = performance.now();
    for (const band of this.bands.values()) {
      band.playing?.cancel();
      band.playing = undefined;
      band.next = now + band.phase * this.interval;
    }
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.visible || this.reduced || !this.interval) return;
    let next = Infinity;
    for (const band of this.bands.values()) next = Math.min(next, band.next);
    if (Number.isFinite(next)) {
      // A browser timer's delay is a signed 32-bit integer, even when the setting isn't.
      this.timer = setTimeout(this.sweep, Math.min(2 ** 31 - 1, Math.ceil(next - performance.now())));
    }
  }

  private sweep = () => {
    const now = performance.now();
    for (const [element, band] of this.bands) {
      if (band.next > now) continue;
      band.next = now + this.interval;
      const icon = element.ownerSVGElement;
      if (!element.isConnected || icon?.checkVisibility?.({ visibilityProperty: true }) === false ||
        icon?.closest("[data-motion-hold]")) continue;
      band.playing = element.animate(
        [{ transform: "translateX(-12px) skewX(-18deg)", opacity: 0 },
          { opacity: 0.5, offset: 0.5 }, { transform: "translateX(32px) skewX(-18deg)", opacity: 0 }],
        { duration: Math.min(SWEEP, this.interval / 3), easing: "ease-in-out" },
      );
    }
    this.schedule();
  };
}

export const iconSheen = new IconSheen();
