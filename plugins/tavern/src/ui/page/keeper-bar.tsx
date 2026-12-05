import { experimental_useAppPanel, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, type ReactNode } from "react";
import { age } from "../../core/marks.ts";
import type { SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { TALK_TAB } from "./talk-tab.tsx";

const liveMarks = { Idle: "○", Working: "●", Archived: "□", Failed: "×", Closed: "✓",
  Held: "‖", Stopping: "◐", Waiting: "◷" } satisfies Record<SurfaceStanding["liveness"], string>;

export function Liveness({ liveness, detail }: { liveness: SurfaceStanding["liveness"]; detail?: string | null }) {
  return <span className={`tv-live tv-live-${liveness.toLowerCase()}`}>
    <span className="tv-live-mark" aria-hidden="true">{liveMarks[liveness]}</span>{liveness === "Closed" ? "Keeper finished" : liveness.toLowerCase()}{detail && ` · ${detail}`}
  </span>;
}

export function KeeperIdentity({ standing: { keeper, quest, label, liveness }, unavailable, className, liveness: showLiveness = true }: {
  standing: Pick<SurfaceStanding, "keeper" | "quest" | "label" | "liveness">; unavailable: boolean; className?: string; liveness?: boolean;
}) {
  const navigate = useBbNavigate();
  return <span className={`tv-keeper-identity ${className ?? ""}`}>
    <ClassIcon job={quest.kind === "home" ? "home-keeper" : "keeper"}
      change={{ identity: keeper.threadId, state: liveness, ready: !unavailable }} />
    {unavailable ? <strong>{keeper.name}</strong> : <a href={`/threads/${encodeURIComponent(keeper.threadId)}`}
      aria-label={`Open ${keeper.name}’s thread for ${label ?? quest.name}`} onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate.toThread(keeper.threadId);
      }}>{keeper.name}</a>}
    {showLiveness && <Liveness liveness={liveness} />}
  </span>;
}

export function KeeperBar({ standing, unavailable, now, focusMessage, homeActions, homeHeading }: {
  standing: SurfaceStanding; unavailable: boolean; now: number; focusMessage?: boolean; homeActions?: ReactNode; homeHeading?: ReactNode;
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
      <ClassIcon job={home ? "home-keeper" : "keeper"} size={24} change={{ identity: keeper.threadId,
        state: JSON.stringify([liveness, standing.openAsks, standing.oldestAt]), ready: !unavailable }} />
      <div className="tv-keeper-name">
        <span><strong>{keeper.name}</strong> <span className="tv-keeper-role">{home ? "Home Keeper" : "Keeper"}</span></span>
        <Liveness liveness={liveness} detail={elapsed && `${elapsed}${elapsed === "just now" ? "" : " ago"}`} />
      </div>
      <div className="tv-keeper-actions">
        {!home && messageControl}
        <button className="btn" type="button" disabled={unavailable} onClick={open}><Glyph name="external" size={12} />Open {keeper.name}’s thread</button>
      </div>
    </section>;
  return home ? <><div className="tv-title-row">
    {homeHeading}<div className="tv-title-actions">{messageControl}{homeActions}</div>
  </div>{bar}</> : bar;
}
