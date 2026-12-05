import { experimental_useAppPanel, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, type ReactNode } from "react";
import { age } from "../../core/marks.ts";
import type { SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { ClassTile } from "../kit/class-icon.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { TALK_TAB } from "./talk-tab.tsx";

/** A Keeper's liveness: a small square (filled while it runs or after it failed, hollow at rest) and the word. */
export function Liveness({ liveness, detail }: { liveness: string; detail?: string | null }) {
  return <span className={`tv-live tv-live-${liveness.toLowerCase()}`}>
    <span className="tv-live-mark" aria-hidden="true" />{liveness === "Closed" ? "Keeper finished" : liveness.toLowerCase()}{detail && ` · ${detail}`}
  </span>;
}

export function KeeperBar({ standing, unavailable, now, focusMessage, homeActions }: {
  standing: SurfaceStanding; unavailable: boolean; now: number; focusMessage?: boolean; homeActions?: ReactNode;
}) {
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const { keeper, quest, liveness, keeperUpdatedAt } = standing;
  const messageButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (focusMessage) messageButton.current?.focus(); }, [focusMessage]);
  const elapsed = keeperUpdatedAt !== null ? age(keeperUpdatedAt, now, true) : null;
  const home = quest.kind === "home";
  const open = () => navigate.toThread(keeper.threadId);
  const message = () => {
    if (!panel.openTab({ tab: TALK_TAB, params: { questId: quest.questId }, title: `Message ${keeper.name}` })) open();
  };
  const messageControl = <button ref={messageButton} className={home ? "btn pri" : "btn"} type="button"
    disabled={unavailable || liveness === "Archived"} onClick={message}>Message {keeper.name}</button>;
  const bar = <section className="tv-keeper-bar" aria-label="Current Keeper">
      <ClassTile job={home ? "home-keeper" : "keeper"} size={18} />
      <div className="tv-keeper-name">
        <span><strong>{keeper.name}</strong> <span className="tv-keeper-role">{home ? "Home Keeper" : "Keeper"}</span></span>
        <Liveness liveness={liveness} detail={elapsed && `${elapsed}${elapsed === "just now" ? "" : " ago"}`} />
      </div>
      <div className="tv-keeper-actions">
        {!home && messageControl}
        <button className="btn" type="button" disabled={unavailable} onClick={open}><Glyph name="external" size={12} />Open {keeper.name}’s thread</button>
      </div>
    </section>;
  return home ? <><div className="tv-inline-actions tv-home-message-actions">{messageControl}{homeActions}</div>{bar}</> : bar;
}
