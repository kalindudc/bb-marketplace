import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import type { QuestId } from "../../core/ids.ts";
import { plainWords } from "../../core/plain-words.ts";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { QuestCrest } from "../kit/crest.tsx";
import { StatusLine } from "../status-line.tsx";
import { inView } from "../kit/motion.ts";
import { HeldTag, PageLink, StateMark, questPath } from "./sidebar.tsx";
import "./quest-peek.css";

export type PeekTrigger = HTMLAttributes<HTMLElement> & { ref: (node: HTMLElement | null) => void; "data-quest-peek-trigger": "" };
const OPEN_DELAY = 300;
const LEAVE_DELAY = 180;
let activePeek: { card: HTMLElement; close: () => void } | undefined;

function place(card: HTMLElement, row: HTMLElement) {
  const { top, right, bottom, left } = row.getBoundingClientRect();
  const { clientWidth: width, clientHeight: height } = card.ownerDocument.documentElement;
  const margin = 8;
  const gap = 4;
  const cardWidth = card.offsetWidth;
  const beside = width - right - gap - margin >= cardWidth ? right + gap : left - gap - margin >= cardWidth ? left - gap - cardWidth : null;
  const above = top - gap - margin;
  const below = height - bottom - gap - margin;
  const maxHeight = beside !== null ? height - 2 * margin : Math.max(above, below, 0);
  card.style.maxHeight = `${maxHeight}px`;
  const cardHeight = card.offsetHeight;
  card.style.left = `${beside ?? Math.min(Math.max(left, margin), width - cardWidth - margin)}px`;
  card.style.top = `${beside !== null ? Math.min(Math.max(top, margin), height - cardHeight - margin)
    : below >= cardHeight || below >= above ? bottom + gap : top - gap - cardHeight}px`;
}

function PeekContents({ questId, onChoose }: { questId: QuestId; onChoose: () => void }) {
  const query = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.peek", input: { questId } });
  if (!query.data) return <span role="status">{query.error ? "Could not load the quest preview." : "Loading quest preview…"}</span>;
  const { standing, verified, total, ask } = query.data;
  const { quest, keeper } = standing;
  const path = quest.kind === "home" ? "home" : questPath(questId);
  return <>
    <strong className="tv-peek-title"><QuestCrest {...quest} size={24} />{plainWords(standing.label ?? quest.name) || "Quest"}</strong>
    <span className="tv-peek-facts"><span><StateMark {...standing} /> {standing.state}: {standing.reason} <HeldTag {...standing} /></span>
      <span>{verified} of {total} steps verified</span></span>
    <span className="tv-peek-keeper"><ClassIcon job={quest.kind === "home" ? "home-keeper" : "keeper"} size={17} />
      <span>Keeper: {plainWords(keeper.name) || "Name not recorded"}</span></span>
    <StatusLine update={standing.update} />
    {ask && <span className="tv-peek-question" data-content>{ask.question}</span>}
    <span className="tv-peek-actions" onClick={onChoose}>
      {ask && <PageLink className="btn pri" path={questPath(questId, ask.id)}>Answer</PageLink>}
      <PageLink className="btn" path={path}>Open quest</PageLink>
    </span>
  </>;
}

export function QuestPeek({ questId, children }: { questId: QuestId; children: (props: PeekTrigger) => ReactNode }) {
  const id = useId();
  const anchor = useRef<HTMLElement | null>(null);
  const card = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const clear = () => clearTimeout(timer.current);
  const close = () => { clear(); setOpen(false); };
  const reveal = () => {
    clear();
    if (!open) timer.current = setTimeout(() => setOpen(true), OPEN_DELAY);
  };
  const leave = () => {
    clear();
    timer.current = setTimeout(() => {
      const trigger = anchor.current;
      const preview = card.current;
      const focus = trigger?.ownerDocument.activeElement;
      if (!trigger?.matches(":hover, :focus-visible") && !preview?.matches(":hover") && !preview?.contains(focus ?? null)) close();
    }, LEAVE_DELAY);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    const preview = card.current;
    const trigger = anchor.current;
    if (!open || !preview?.showPopover || !trigger) return;
    const doc = trigger.ownerDocument;
    const row = trigger.closest<HTMLElement>("[data-peek-row]") ?? trigger;
    if (activePeek?.card.contains(doc.activeElement)) { close(); return; }
    activePeek?.close();
    activePeek = { card: preview, close };
    preview.showPopover();
    const fit = () => inView(trigger) ? place(preview, row) : close();
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(preview);
    resize.observe(row);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (preview.contains(doc.activeElement)) trigger.focus({ preventScroll: true });
      close();
    };
    doc.addEventListener("keydown", escape, true);
    doc.addEventListener("scroll", fit, true);
    doc.defaultView?.addEventListener("resize", fit);
    return () => {
      if (activePeek?.card === preview) activePeek = undefined;
      resize.disconnect();
      doc.removeEventListener("keydown", escape, true);
      doc.removeEventListener("scroll", fit, true);
      doc.defaultView?.removeEventListener("resize", fit);
      if (preview.matches(":popover-open")) preview.hidePopover();
    };
  }, [open]);
  return <>
    {children({
      ref: node => { anchor.current = node; }, "data-quest-peek-trigger": "", "aria-controls": open ? id : undefined,
      onPointerEnter: event => { if (event.pointerType === "mouse") reveal(); },
      onPointerLeave: event => { if (event.pointerType === "mouse") leave(); },
      onFocus: event => { if (event.currentTarget.matches(":focus-visible")) reveal(); },
      onBlur: leave,
      onKeyDown: event => { if (event.key === "Escape") clear(); },
    })}
    {open && <span ref={card} id={id} className="tavern tv-quest-peek" role="group" aria-label="Quest preview"
      popover="manual" onPointerEnter={clear} onPointerLeave={leave} onFocus={clear} onBlur={leave}>
      <PeekContents questId={questId} onChoose={close} />
    </span>}
  </>;
}
