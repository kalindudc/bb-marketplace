import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import type { SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { TavernNotice } from "../setup.tsx";
import { PageLink } from "./sidebar.tsx";

export function homeNoticeKey(home?: SurfaceStanding) {
  if (!home) return "missing";
  return home.keeperFailed ? `${home.keeper.threadId}:${home.liveness}:${home.keeperUpdatedAt}` : null;
}

function readDismissal(plugin: string) {
  try { return globalThis.localStorage?.getItem(`${plugin}:home-notice`) ?? null; }
  catch { return null; }
}

function saveDismissal(plugin: string, value: string | null) {
  try {
    const key = `${plugin}:home-notice`;
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch { /* Dismiss still hides the notice until this view remounts. */ }
}

export function HomeNotice({ home }: { home?: SurfaceStanding }) {
  const plugin = experimental_usePluginId();
  const [dismissed, setDismissed] = useState(() => readDismissal(plugin));
  const episode = homeNoticeKey(home);
  useEffect(() => {
    if (episode !== null) return;
    saveDismissal(plugin, null);
    setDismissed(null);
  }, [episode, plugin]);
  if (episode === null || episode === dismissed) return null;
  return <TavernNotice label="Home Keeper unavailable" warning>
    <div>
      <h3>{home ? "The home Keeper is unavailable" : "No home Keeper yet"}</h3>
      <p>Ravens and automatic Keeper replacements need a home Keeper.</p>
    </div>
    <div className="tv-setting-actions">
      <PageLink className="btn pri" path="home/start">Start Home Keeper</PageLink>
      <button type="button" className="btn ghost" onClick={() => { saveDismissal(plugin, episode); setDismissed(episode); }}>Dismiss</button>
    </div>
  </TavernNotice>;
}

export function ResetHomeNotice() {
  const plugin = experimental_usePluginId();
  const [dismissed, setDismissed] = useState(() => readDismissal(plugin));
  if (!dismissed) return null;
  return <button type="button" className="btn" onClick={() => { saveDismissal(plugin, null); setDismissed(null); }}>
    Show the Home Keeper warning again
  </button>;
}
