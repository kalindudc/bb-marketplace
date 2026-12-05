import { experimental_useAppPanel, useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { TALK_TAB } from "./talk-tab.tsx";

export function KeeperBar({ standing, unavailable }: { standing: SurfaceStanding; unavailable: boolean }) {
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const { keeper, quest, liveness } = standing;
  const home = quest.kind === "home";
  const open = () => navigate.toThread(keeper.threadId);
  const message = () => {
    if (!panel.openTab({ tab: TALK_TAB, params: { questId: quest.questId } })) open();
  };
  return <section className="tv-keeper-bar" aria-label="Current Keeper">
    <ClassIcon job={home ? "home-keeper" : "keeper"} size={20} />
    <div className="tv-keeper-name"><strong>{keeper.name}</strong><span>{home ? "Home Keeper" : "Keeper"} · {liveness}</span></div>
    <div className="tv-keeper-actions">
      <button className="btn" type="button" disabled={unavailable} onClick={message}>Message {keeper.name}</button>
      <button className="btn ghost" type="button" disabled={unavailable} onClick={open}>Open thread</button>
    </div>
  </section>;
}
