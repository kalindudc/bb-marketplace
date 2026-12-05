import { useBbNavigate, type PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState } from "react";
import type { NeedsView, SurfaceStanding } from "../../core/surfaces-rpc.ts";
import { PANEL_PATH, questPath } from "./sidebar.tsx";

type Picker = "quest" | "keeper";
export type PaletteAction = "next-ask" | "open-room" | "open-home" | "open-insights" | Picker;
const canOpenQuest = ({ closed, quest }: SurfaceStanding) => !closed && quest.kind !== "home";
const canMessage = ({ closed, liveness }: SurfaceStanding) => !closed && !["Archived", "Failed", "Closed"].includes(liveness);

export function paletteChoices(view: NeedsView | undefined, picker: Picker) {
  return (view?.standings ?? []).filter(picker === "quest" ? canOpenQuest : canMessage)
    .map(({ quest, keeper }) => ({
      id: quest.questId,
      label: picker === "quest" ? quest.name + (quest.kind === "outpost" ? " · Outpost" : "")
        : `${keeper.name} · ${quest.kind === "home" ? "Home Keeper" : quest.name}`,
      path: questPath(quest.questId),
      threadId: keeper.threadId,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function registerPalette(app: PluginAppBuilder, view: () => NeedsView | undefined,
  run: (action: PaletteAction) => unknown, ready: () => boolean) {
  for (const [id, title, action, available] of [
    ["next-ask", "Answer the oldest ask", "next-ask", () => !!view()?.queue.length],
    ["go-to-quest", "Go to quest…", "quest", () => !!view()?.standings.some(canOpenQuest)],
    ["message-keeper", "Message a Keeper…", "keeper", () => !!view()?.standings.some(canMessage)],
    ["open-room", "Open the Common room", "open-room", () => true],
    ["open-home", "Open the Home Keeper page", "open-home", () => !!view()?.standings.some(({ quest }) => quest.kind === "home")],
    ["open-insights", "Open Insights", "open-insights", () => true],
  ] as const) {
    app.commands.register({ id, title: `Tavern: ${title}`, isAvailable: () => ready() && available(),
      run: async () => { if (ready() && available()) await run(action); } });
  }
}

export function PalettePicker({ picker, view, close }: { picker: Picker; view?: NeedsView; close: () => void }) {
  const navigate = useBbNavigate();
  const title = picker === "quest" ? "Go to quest" : "Message a Keeper";
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const choices = paletteChoices(view, picker).filter(({ label }) => label.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    search.current?.focus();
    return () => { if (el.open) el.close(); };
  }, []);
  return <dialog ref={dialog} className="tavern tv-palette" aria-labelledby={id} onClose={close}>
    <h2 id={id}>{title}</h2>
    <input ref={search} type="search" aria-label={picker === "quest" ? "Find a quest or outpost" : "Find a Keeper"}
      value={query} onChange={event => setQuery(event.currentTarget.value)} />
    {choices.length ? <ul aria-label={picker === "quest" ? "Open quests and outposts" : "Available Keepers"}>
      {choices.map(choice => <li key={choice.id}><button className="btn ghost" type="button" onClick={() => {
        dialog.current?.close();
        if (picker === "quest") navigate.toPluginPanel(PANEL_PATH, { subPath: choice.path });
        else navigate.toThread(choice.threadId);
      }}>{choice.label}</button></li>)}
    </ul> : <p className="m" role="status">{picker === "quest" ? "No matching quests or outposts." : "No matching Keepers."}</p>}
    <div className="tv-inline-actions"><button type="button" className="btn" onClick={() => dialog.current?.close()}>Cancel</button></div>
  </dialog>;
}
