const DURATION = { arrival: 1500, settle: 240, working: 2800, verified: 260, close: 1500, feedback: 120, "icon-event": 360 } as const;
export type Cue = keyof typeof DURATION;
export const TYPING_HOLD_MS = 2000;
const WINDOW_MS = 30_000;
const MOTION_PER_WINDOW_MS = 5000;
const slots = (surface: string) => surface.startsWith("thread:") ? 1 : 3;
const TEXT_FIELD = "input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, [contenteditable=''], [contenteditable=true]";
const HOLD = "[data-motion-hold], .tavern [role=alert], .tavern[role=alert]";
const FEEDBACK = ".btn, .ibtn, .tv-nav-row, .tv-room-row, .journal-row, .tv-ask-toggle, .tv-quest-segment, .tv-fold > summary, .tv-surface .tv-records > li";

type Span = { surface: string; id: string; start: number; end: number };
type Playing = { el: Element; kind: Cue; span: Span; timer: ReturnType<typeof setTimeout> };

export function inView(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (!el.isConnected || !view || el.checkVisibility?.({ visibilityProperty: true }) === false) return false;
  const r = el.getBoundingClientRect();
  let { top, bottom, left, right } = r;
  for (let parent = el.parentElement; parent && parent !== el.ownerDocument.documentElement; parent = parent.parentElement) {
    const { overflowX, overflowY } = view.getComputedStyle(parent);
    if (overflowX === "visible" && overflowY === "visible") continue;
    const clip = parent.getBoundingClientRect();
    if (overflowX !== "visible") { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
    if (overflowY !== "visible") { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
    if (right <= left || bottom <= top) return false;
  }
  return Math.min(bottom, view.innerHeight) > Math.max(top, 0) && Math.min(right, view.innerWidth) > Math.max(left, 0);
}

class Coordinator {
  private readonly playing = new Set<Playing>();
  private history: Span[] = [];
  private paused = false;
  private reduced = false;
  private held = false;
  private composing = false;
  private lastInput = -Infinity;
  private doc?: Document;
  private off?: () => void;
  private observer?: MutationObserver;

  activate(doc: Document) {
    this.dispose();
    this.doc = doc;
    const view = doc.defaultView;
    const media = view?.matchMedia("(prefers-reduced-motion: reduce)");
    const onVisibility = () => this.setPaused(doc.hidden);
    const onPreference = () => this.setReduced(media?.matches ?? false);
    const onText = (event: Event) => {
      const target = event.composedPath()[0];
      if (!(target instanceof Element) || !target.closest(TEXT_FIELD)) return;
      if (event.type === "focusout" && !this.composing) return;
      if (event.type === "compositionstart" || event.type === "compositionupdate") this.composing = true;
      if (event.type === "compositionend" || event.type === "focusout") this.composing = false;
      this.typed();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.composedPath()[0];
      if (!(target instanceof Element) || !target.closest(".tavern")) return;
      const el = target.closest(FEEDBACK);
      if (!el || !el.closest(".tavern") || el.matches(":disabled, [aria-disabled=true]")) return;
      if (event.type === "pointerover" && (event.pointerType === "touch" || event.relatedTarget instanceof Node && el.contains(event.relatedTarget))) return;
      this.cue(el.closest(".tv-surface, .tv-surface-nav") ? "page" : "thread:controls", el, "feedback", event.type);
    };
    const text = ["input", "compositionstart", "compositionupdate", "compositionend", "focusout"];
    for (const type of text) doc.addEventListener(type, onText, true);
    doc.addEventListener("pointerover", onPointer, { capture: true, passive: true });
    doc.addEventListener("pointerdown", onPointer, { capture: true, passive: true });
    doc.addEventListener("visibilitychange", onVisibility);
    doc.addEventListener("scroll", this.recheck, true);
    view?.addEventListener("resize", this.recheck);
    media?.addEventListener("change", onPreference);
    this.observer = new MutationObserver(this.recheck);
    onVisibility();
    onPreference();
    this.off = () => {
      for (const type of text) doc.removeEventListener(type, onText, true);
      doc.removeEventListener("pointerover", onPointer, true);
      doc.removeEventListener("pointerdown", onPointer, true);
      doc.removeEventListener("visibilitychange", onVisibility);
      doc.removeEventListener("scroll", this.recheck, true);
      view?.removeEventListener("resize", this.recheck);
      media?.removeEventListener("change", onPreference);
    };
    const off = this.off;
    return () => { if (this.off === off) this.dispose(); };
  }

  dispose() {
    this.stop();
    this.off?.();
    this.observer?.disconnect();
    this.off = undefined;
    this.doc = undefined;
    this.observer = undefined;
    this.history = [];
    this.paused = this.reduced = this.held = this.composing = false;
    this.lastInput = -Infinity;
  }

  typed() { this.lastInput = performance.now(); this.stop(); }
  setPaused(value: boolean) { this.paused = value; if (value) this.stop(); }
  setReduced(value: boolean) { this.reduced = value; if (value) this.stop(); }
  setHeld(value: boolean) { this.held = value; if (value) this.stop(); }

  private recheck = () => {
    if (!this.playing.size) return;
    this.refreshHold();
    for (const cue of this.playing) if (!inView(cue.el)) this.end(cue);
  };

  private refreshHold() {
    if (this.doc) this.setHeld(Array.from(this.doc.querySelectorAll(HOLD)).some(inView));
  }

  cue(surface: string, el: Element | null | undefined, kind: Cue, key: string): boolean {
    if (!el?.isConnected || this.reduced || this.paused || this.composing || (el.ownerDocument && el.ownerDocument !== this.doc)) return false;
    const now = performance.now();
    if (now - this.lastInput < TYPING_HOLD_MS) return false;
    this.refreshHold();
    if (this.held || (this.doc && !inView(el))) return false;
    if ([...this.playing].some(cue => cue.el === el && cue.kind === kind)) return false;

    const id = JSON.stringify([surface, kind, key]);
    const duration = DURATION[kind];
    const span = { surface, id, start: now, end: now + duration };
    if (kind !== "feedback") {
      if ([...this.playing].filter(cue => cue.kind !== "feedback" && cue.span.surface === surface).length >= slots(surface)) return false;
      if ([...this.playing].filter(cue => cue.kind !== "feedback").length >= slots("page") + slots("thread:")) return false;
      const start = now - WINDOW_MS;
      this.history = this.history.filter(previous => previous.end > start);
      const spans = this.history.filter(previous => previous.surface === surface);
      if (spans.some(previous => previous.id === id)) return false;
      let end = start, used = 0;
      for (const prior of [...spans, span]) {
        used += Math.max(0, prior.end - Math.max(end, prior.start));
        end = Math.max(end, prior.end);
      }
      if (used > MOTION_PER_WINDOW_MS) return false;
      this.history.push(span);
    } else if ([...this.playing].some(cue => cue.kind === "feedback")) {
      this.stop(undefined, "feedback");
    }

    const cue: Playing = { el, kind, span, timer: setTimeout(() => this.end(cue), duration) };
    this.playing.add(cue);
    if (this.playing.size === 1 && this.doc) this.observer?.observe(this.doc.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["data-motion-hold", "role", "open", "hidden"],
    });
    el.classList.add(`tv-motion-${kind}`);
    return true;
  }

  stop(el?: Element, kind?: Cue) {
    for (const cue of this.playing) if ((!el || cue.el === el) && (!kind || cue.kind === kind)) this.end(cue);
  }

  private end(cue: Playing) {
    this.playing.delete(cue);
    clearTimeout(cue.timer);
    cue.el.classList.remove(`tv-motion-${cue.kind}`);
    if (!this.playing.size) this.observer?.disconnect();
  }
}

export const motion = new Coordinator();

export class MotionBaseline<T> {
  private seen?: { scope: string; value: T };
  update(scope: string, value: T, ready: boolean): T | undefined {
    if (this.seen?.scope !== scope) this.seen = undefined;
    if (!ready) return undefined;
    const before = this.seen?.value;
    this.seen = { scope, value };
    return before;
  }
}
