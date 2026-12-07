import { experimental_useProviders, experimental_useRpcQuery, useBbNavigate, useComposer, type ComposerSelection, type PluginAppBuilder, type PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState } from "react";
import { questStartRefusal } from "../../core/quest-draft.ts";
import { deriveQuestName, questName } from "../../core/quest-name.ts";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { homeRpc } from "../../server/rpc.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { readRemembered, writeRemembered } from "../kit/remember.ts";
import { PageLink } from "../page/sidebar.tsx";
import { armQuest, changeQuestDraft, questDraft, toggleNewQuest } from "./new-quest.ts";
import "./new-quest.css";

function QuestSwitch() {
  const composer = useComposer();
  const description = useId();
  return <div className="tavern tv-start-switch">
    <button type="button" className="btn ghost" aria-pressed={!!questDraft(composer.draft).choice}
      aria-describedby={description} aria-keyshortcuts="Alt+Meta+T" onClick={() => toggleNewQuest(composer)}>Quest</button>
    <span id={description} className="sr">Start this thread as a Tavern quest</span>
  </div>;
}

function QuestNameEditor({ name, rename }: { name: string; rename: (name: string) => void }) {
  const [value, setValue] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const edit = useRef<HTMLInputElement>(null);
  const returnFocus = useRef(false);
  const errorId = useId();
  useEffect(() => {
    if (value !== null) { edit.current?.focus(); edit.current?.select(); }
    else if (returnFocus.current) { returnFocus.current = false; button.current?.focus(); }
  }, [value === null]);
  const finish = () => { setInvalid(false); returnFocus.current = true; setValue(null); };
  return value === null
    ? <button ref={button} type="button" className="btn ghost tv-start-name" onClick={() => setValue(name)}
      aria-label={`Quest name: ${name || "from the first line"}. Rename`} title={name || "From the first line"}>
      <span>{name || "From the first line"}</span><Glyph name="edit" size={14} /></button>
    : <span className="tv-start-name">
      <input ref={edit} value={value} aria-label="Quest name" aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined} onChange={event => { setInvalid(false); setValue(event.target.value); }}
        onKeyDown={event => {
          if (event.key !== "Escape" && event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") { finish(); return; }
          const parsed = value.trim() ? questName.safeParse(value) : null;
          if (parsed && !parsed.success) { setInvalid(true); return; }
          rename(parsed?.data ?? "");
          finish();
        }} />
      {invalid && <span id={errorId} className="tv-start-alert" role="alert">Use plain words, at most 32 characters.</span>}
    </span>;
}

const restoring = new Map<string, Promise<unknown>>();

function useQuestSelection(composer: PluginComposerApi, seed: number | undefined) {
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");
  const [restoreError, setRestoreError] = useState("");
  const memory = `new-quest-pickers:${composer.key}`;
  const previous = readRemembered<ComposerSelection | null>(memory);
  const switchInFlight = useRef<Promise<unknown> | null>(null);
  const attempted = useRef<number | undefined>(undefined);

  const restore = () => {
    const selection = readRemembered<ComposerSelection | null>(memory);
    const current = composer.selection;
    if (!selection?.providerId || !current?.providerId || restoring.has(memory)) return;
    if (current.providerId !== "pi" && current.providerId !== selection.providerId ||
        current.providerId === selection.providerId && current.model === selection.model) {
      writeRemembered(memory, null);
      return;
    }
    const failed = () => setRestoreError("Could not restore your previous model. Pick it below.");
    const pending = composer.setSelection(selection).then(result => {
      if (result.providerId === selection.providerId && (!selection.model || result.model === selection.model)) {
        writeRemembered(memory, null);
      } else failed();
    }, failed).finally(() => {
      restoring.delete(memory);
    });
    restoring.set(memory, pending);
  };

  const usePi = () => {
    if (switchInFlight.current || seed === undefined || composer.selection?.providerId === "pi") return;
    const { providerId, model, reasoningLevel, serviceTier, permissionMode } = composer.selection ?? {};
    if (!providerId) return;
    if (!readRemembered(memory)) writeRemembered(memory, { providerId, model, reasoningLevel, serviceTier, permissionMode });
    attempted.current = seed;
    setSwitching(true);
    setError("");
    setRestoreError("");
    switchInFlight.current = composer.setSelection({ providerId: "pi" }).then(result => {
      if (result.providerId !== "pi") setError("Tavern couldn't switch to Pi. Quests run on Pi.");
    }, () => { setError("Tavern couldn't switch to Pi. Quests run on Pi."); }).finally(() => {
      switchInFlight.current = null;
      setSwitching(false);
      if (questDraft(composer.draft).choice?.mode !== "quest") restore();
    });
  };

  useEffect(() => {
    if (seed !== undefined && attempted.current !== seed && !restoring.has(memory)) usePi();
    if (seed === undefined) {
      attempted.current = undefined;
      if (!switchInFlight.current) restore();
    }
  }, [composer, seed, composer.selection?.providerId]);
  useEffect(() => composer.onSubmitted(() => {
    if (seed !== undefined) restore();
  }), [composer, seed]);

  return { switching, usePi, previous, error, restoreError };
}

type HomeDraftSender = (composer: PluginComposerApi, expectedThreadId?: string) => Promise<void>;
type BindHome = (key: string, run: () => Promise<void>) => () => void;

function QuestStartStrip({ sendHome, bindHome }: { sendHome: HomeDraftSender; bindHome: BindHome }) {
  const composer = useComposer();
  const navigate = useBbNavigate();
  const { choice, goal, textOnly } = questDraft(composer.draft);
  const quest = choice?.mode === "quest" ? choice : undefined;
  const telling = choice?.mode === "home";
  const { model, projectId, environment, providerId } = composer.selection ?? {};
  const { switching, usePi, previous, error, restoreError } = useQuestSelection(composer, quest?.seed);
  const { providers } = experimental_useProviders();
  const previousProvider = previous?.providerId && (providers.find(provider => provider.id === previous.providerId)?.displayName ?? "your previous provider");
  const placement = environment?.type === "host" ? { hostId: environment.hostId }
    : environment?.type === "reuse" ? { environmentId: environment.environmentId }
    : environment?.type === "provider" && environment.machine?.type === "existing" ? { hostId: environment.machine.hostId } : {};
  const preview = experimental_useRpcQuery({
    contract: surfacesRpc, method: "draft.preview",
    input: { seed: quest?.seed ?? 0, ...(projectId && projectId !== "proj_personal" ? { projectId } : {}),
      ...(placement.hostId ? { hostId: placement.hostId } : {}), ...(placement.environmentId ? { environmentId: placement.environmentId } : {}) },
    enabled: !!quest,
  });
  const home = experimental_useRpcQuery({ contract: homeRpc, method: "home.status", input: {}, enabled: !!choice });
  const holder = home.data;
  const homeName = holder?.name ?? "the home Keeper";
  const keeper = preview.data?.keeper ?? "A Keeper";
  const name = quest?.name ?? (goal ? deriveQuestName(goal) : "");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ line: string; threadId: string; name: string }>();
  const [sendError, setSendError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const announced = useRef<number | undefined>(undefined);
  const questRefusal = quest && questStartRefusal(projectId, providerId, goal);
  const homeRefusal = home.error ? "The home Keeper is unavailable."
    : holder?.failed ? `${holder.name} isn't running, so nothing was sent.`
    : home.data === null ? "Start the home Keeper first."
    : !textOnly ? "This action sends text only. Open the home Keeper's thread to send attachments or mentions."
    : !goal ? "Write a goal first." : "";
  const send = async () => {
    if (!telling || !holder || homeRefusal || sending) return;
    setSendError("");
    setSending(true);
    try {
      await sendHome(composer, holder.threadId);
      const at = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date());
      setNotice({ line: `Sent to ${holder.name} at ${at}`, threadId: holder.threadId, name: holder.name });
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "Tavern could not send this goal. Try again.");
    } finally { setSending(false); }
  };
  useEffect(() => {
    if (telling) return bindHome(composer.key, send);
    setSendError("");
  }, [bindHome, composer, telling, holder, homeRefusal, sending, goal]);
  useEffect(() => { if (choice) setNotice(undefined); }, [choice?.mode]);
  useEffect(() => {
    if (!quest) { announced.current = undefined; setAnnouncement(""); return; }
    if (announced.current === quest.seed || !preview.data || questRefusal || switching) return;
    announced.current = quest.seed;
    setAnnouncement(`Quest on. ${keeper} will keep ${name} on Pi${previousProvider ? `, switched from ${previousProvider}` : ""}. Enter starts it.`);
  }, [quest?.seed, keeper, name, preview.data, !!questRefusal, switching, previousProvider]);

  if (!choice) return notice ? <section className="tavern tv-start-strip" aria-label="Tavern">
    <div className="tv-start-line"><span role="status">{notice.line}</span>
      <button type="button" className="btn ghost tv-start-end" onClick={() => navigate.toThread(notice.threadId)}>Open {notice.name}'s thread</button></div>
  </section> : restoreError ? <p className="tavern tv-start-strip" role="status">{restoreError}</p> : null;

  const refusal = telling ? homeRefusal || sendError : questRefusal?.fix === "pi"
    ? (switching ? "" : error || questRefusal.text) : questRefusal?.text;
  return <section className={`tavern tv-start-strip${refusal ? " tv-start-refused" : ""}`}
    aria-label={telling ? `Tavern: send to ${homeName}` : "Tavern quest: what starts on send"}>
    <div className="tv-start-line">
      <ClassIcon job={telling ? "home-keeper" : "keeper"} size={20} />
      <span>{telling ? holder?.name ?? "Home Keeper" : keeper}</span>
      {telling ? <>
        {holder && <span className="m tv-start-home-role">· home Keeper</span>}
        <button type="button" className="btn pri tv-start-end" aria-keyshortcuts="Alt+Meta+Enter"
          disabled={!holder || !!homeRefusal || sending} onClick={() => void send()}>Send to {homeName}</button>
      </> : <>
        <span aria-hidden="true" className="m">·</span>
        <QuestNameEditor key={quest!.seed} name={name}
          rename={name => changeQuestDraft(composer, { ...quest!, name })} />
        <button type="button" className="btn ghost tv-start-end tv-start-alt" aria-label={`Tell ${homeName} instead`} onClick={() => {
          changeQuestDraft(composer, { mode: "home" }); composer.focus();
        }}><ClassIcon job="home-keeper" size={16} /><span>Tell {homeName} instead</span></button>
      </>}
    </div>
    {refusal ? <div className="tv-start-line tv-start-alert">
      <span role="alert">{refusal}</span>
      {!telling && questRefusal?.fix === "pi" && <button type="button" className="btn" onClick={usePi}>Use Pi</button>}
      {telling && (!holder || holder.failed || home.error) && <PageLink path="home" className="btn">Open Home Keeper</PageLink>}
    </div> : <div className="tv-start-facts">
      {telling ? <><span>Goes to {holder ? `${homeName}'s thread` : "the home Keeper's thread"}; you stay here</span>
        <span>Text only</span><span>Project and model aren't used</span></>
        : <><span>{switching ? "Switching to Pi…" : `↵ starts ${keeper === "A Keeper" ? "the Keeper" : keeper}'s thread`}</span>
          <span>{preview.data?.project ?? "Selected project"} on {preview.data?.machine ?? (environment?.type === "provider" && environment.machine?.type === "new" ? "a new machine" : "the selected machine")}</span>
          <span title={previousProvider ? `Switched from ${previousProvider}. Remove the Tavern pill to switch back.` : undefined}>
            <span className="tv-start-pi">Pi</span>{providerId === "pi" && `, ${model?.split("/").at(-1) || "default model"}`}</span></>}
    </div>}
    <span className="sr" role="status">{announcement}</span>
  </section>;
}

export function registerQuestSwitch(app: PluginAppBuilder, sendHome: HomeDraftSender) {
  const home = new Map<string, () => Promise<void>>();
  const bindHome: BindHome = (key, run) => {
    home.set(key, run);
    return () => { if (home.get(key) === run) home.delete(key); };
  };
  app.composer.customize({
    id: "tavern-quest-switch", scopes: ["new-thread"],
    actions: [{ id: "quest-switch", component: QuestSwitch }],
    banners: [{ id: "quest-start", chrome: "bare", component: () => <QuestStartStrip sendHome={sendHome} bindHome={bindHome} /> }],
    plusMenu: [{ id: "quest-draft", label: "Draft a Tavern quest", icon: "tavern/board-quest",
      disabled: composer => !!questDraft(composer.draft).choice, run: ({ composer }) => armQuest(composer) }],
  });
  app.composer.experimental_registerCommand({
    id: "send-quest-goal-home", title: "Tavern: Send this draft to the home Keeper",
    defaultShortcut: { key: "Enter", mod: true, alt: true },
    run: ({ composer }) => composer.scope.kind === "new-thread" ? home.get(composer.key)?.() : undefined,
  });
}
