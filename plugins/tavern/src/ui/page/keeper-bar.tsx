import { experimental_useAppPanel, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef } from "react";
import { age } from "../../core/marks.ts";
import type { SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { TALK_TAB } from "./talk-tab.tsx";

export function KeeperBar({ standing, unavailable, now, focusMessage }: {
  standing: SurfaceStanding; unavailable: boolean; now: number; focusMessage?: boolean;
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
  return <section className="tv-keeper-bar" aria-label="Current Keeper">
    <ClassIcon job={home ? "home-keeper" : "keeper"} size={20} />
    <div className="tv-keeper-name">
      <strong>{keeper.name}</strong>
      <span className={`tv-keeper-live tv-keeper-${liveness.toLowerCase()}`}>
        {home ? "Home Keeper" : "Keeper"} {liveness.toLowerCase()}
        {elapsed && ` · ${elapsed}${elapsed === "just now" ? "" : " ago"}`}
      </span>
    </div>
    <div className="tv-keeper-actions">
      <button ref={messageButton} className="btn" type="button" disabled={unavailable} onClick={message}>Message {keeper.name}</button>
      <button className="btn ghost" type="button" disabled={unavailable} onClick={open}>Open thread</button>
    </div>
  </section>;
}
