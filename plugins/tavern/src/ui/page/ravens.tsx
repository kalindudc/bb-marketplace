import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useId, useState, type CSSProperties } from "react";
import { rpcContract } from "../../shared/contract";
import { httpsLink, ravenId, type Raven, type RavenKeeper } from "../../shared/raven";
import type { AttentionItem } from "../../shared/attention";
import { settingsContract, type RavenSetupHistory } from "../../shared/settings";
import { clockTime, glowVars, TimeAgo, useToday } from "../kit";
import { PageGlyph } from "./glyphs";
import { settingLabel } from "./settings-label";

const states = {
  "waiting-home": { label: "Waiting for a Keeper", tone: "you" }, waiting: { label: "Waiting", tone: "you" },
  accepted: { label: "Taken up", tone: "done" }, "set-aside": { label: "Set aside", tone: "quiet" }, undelivered: { label: "Not delivered", tone: "bad" },
} as const;

function State({ raven }: { raven: Raven }) {
  const state = states[raven.state];
  return <span className="tv-raven-state" data-tone={state.tone}><span aria-hidden="true">▪</span> {state.label}</span>;
}
function Source({ link, label = "Open source" }: { link: string; label?: string }) {
  return httpsLink(link) && <a href={link} target="_blank" rel="noreferrer" className="act">{label}</a>;
}
export function RavenCard({ raven, answerAsks = true }: { raven: Raven; answerAsks?: boolean }) {
  const navigate = useBbNavigate();
  return <article className="tavern tv-raven tv-raven-card glow" style={glowVars(`raven:${raven.id}`) as CSSProperties} aria-label={`Raven ${raven.id}`}>
    <header><PageGlyph name="raven" size={24} /><h3>Raven <code>{raven.id}</code></h3><span className="tv-raven-unverified">Unverified</span></header>
    <p className="tv-raven-meta"><time dateTime={new Date(raven.at).toISOString()}>{clockTime(raven.at)}</time><State raven={raven} /></p>
    {raven.line && <blockquote data-content>{raven.line}</blockquote>}
    <p data-content>{raven.reason}</p>
    {raven.matchedQuestIds.length > 0 && <ul className="lg-rows tv-raven-list" aria-label="Matched quest hints">{raven.matchedQuestIds.map((id, index) => {
      const keeper = raven.matches?.find(match => match.questId === id)?.keeperThreadId;
      return <li key={id}><button type="button" className="btn sm" onClick={() => navigate.toPluginPanel("tavern", { subPath: `quest/${id}` })}>Matched quest{raven.matchedQuestIds.length > 1 ? ` ${index + 1}` : ""}</button>
        {keeper && <> · Keeper thread <button type="button" className="lnk-btn act" title={keeper} onClick={() => navigate.toThread(keeper)}>{keeper}</button></>}</li>;
    })}</ul>}
    {!!raven.handoffs && <p>Hand-offs: {raven.handoffs}{raven.keeperThreadId && <> · With <button type="button" className="lnk-btn act" title={raven.keeperThreadId} onClick={() => navigate.toThread(raven.keeperThreadId!)}>{raven.keeperThreadId}</button></>}</p>}
    <div className="tv-raven-links"><Source link={raven.link} />{raven.links.filter(link => link !== raven.link).map((link, i) => <Source key={link} link={link} label={`Context link ${i + 1}`} />)}</div>
    {raven.outcome && <p><strong>Outcome:</strong> <span data-content>{raven.outcome}</span></p>}
    {raven.ackError && <p role="status"><strong>Acknowledgement failed:</strong> <span data-content>{raven.ackError}</span></p>}
    {raven.pushError && <p role="status"><strong>Ask push failed:</strong> <span data-content>{raven.pushError}</span></p>}
    {raven.questId && <button type="button" className="btn sm" onClick={() => navigate.toPluginPanel("tavern", { subPath: `quest/${raven.questId}` })}>Open quest and approvals</button>}
    {raven.reply && <div className="tv-raven-reply"><strong>{raven.reply.sent ? "Reply sent" : "Reply kept in Tavern"}</strong><p data-content>{raven.reply.text}</p></div>}
    <p className="tv-raven-note">A raven is a lead, not your word. {answerAsks ? "Only your typed reply to a listed ask can approve it." : "Ask answers from ravens are off."}</p>
  </article>;
}

export function RavenView({ id, threadId }: { id: string; threadId?: string }) {
  const valid = ravenId.safeParse(id).success;
  const query = experimental_useRpcQuery({ contract: rpcContract, method: "raven", input: { id, ...(threadId ? { threadId } : {}) }, enabled: valid });
  if (!valid || query.data === null) return <p className="tavern tv-empty">Raven not found.</p>;
  if (query.error) return <p role="alert" className="tavern tv-problem">Could not read the raven. <button type="button" className="btn sm" onClick={() => void query.refetch()}>Retry</button></p>;
  return query.data ? <RavenCard raven={query.data} answerAsks={query.data.answerAsks} /> : <p className="tavern tv-empty" role="status">Reading the raven…</p>;
}

export function RavenOrigin({ id }: { id: string }) {
  const navigate = useBbNavigate();
  return <p className="tv-raven-origin"><PageGlyph name="raven" size={15} /> <button type="button" className="lnk-btn act" onClick={() => navigate.toPluginPanel("tavern", { subPath: `raven/${id}` })}>From a raven <code>{id}</code></button></p>;
}

export function RavensLedger({ ravens }: { ravens: Raven[] }) {
  const navigate = useBbNavigate();
  return <section className="tv-raven lg-card" aria-label="Ravens">
    <header><PageGlyph name="raven" size={18} /><h3>Ravens</h3></header>
    <ul className="lg-rows tv-raven-list">{ravens.map(raven => <li key={raven.id}>
      <div className="tv-raven-meta"><button type="button" className="lnk-btn act" onClick={() => navigate.toPluginPanel("tavern", { subPath: `raven/${raven.id}` })}>Raven {raven.id}</button><State raven={raven} /><time dateTime={new Date(raven.at).toISOString()}>{clockTime(raven.at)}</time></div>
      {raven.line && <p data-content>{raven.line}</p>}
      {raven.outcome && <p data-content>{raven.outcome}</p>}
      {!!raven.handoffs && <p>Hand-offs: {raven.handoffs}</p>}<Source link={raven.link} />
    </li>)}</ul>
  </section>;
}

export function RavenSetupAuthor({ by, threadId, threadName }: Pick<RavenSetupHistory["decisions"][number], "by" | "threadId" | "threadName">) {
  const navigate = useBbNavigate();
  if (by !== "agent") return <>you</>;
  if (!threadId) return <>an agent</>;
  const name = threadName ?? "an untitled thread";
  return <button type="button" className="tv-raven-author lnk-btn act" title={name} onClick={() => navigate.toThread(threadId)}>an agent in {name}</button>;
}

export function RavenSetupDecisions({ history, commonRoom = false }: { history?: RavenSetupHistory; commonRoom?: boolean }) {
  const today = useToday();
  const undo = experimental_useRpcMutation({ contract: settingsContract, method: "settingsUndo" });
  const [error, setError] = useState<string | null>(null);
  if (!history?.decisions.length) return null;
  const restore = async (id: string) => {
    setError(null);
    try {
      const result = await undo.mutate({ id, revision: history.revision, why: "Undid a raven setup decision." });
      if (result.code !== "ok") setError(result.problems[0]?.message ?? "Settings changed. Try again.");
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  const daylight = new Date(today).toDateString();
  const show = (decision: RavenSetupHistory["decisions"][number]) => !commonRoom ||
    (decision.undoable && decision.undoneAt === null && new Date(decision.at).toDateString() === daylight);
  const visible = history.decisions.filter(show), folded = history.decisions.filter(decision => !show(decision));
  const rows = (decisions: RavenSetupHistory["decisions"]) => <ul className="lg-rows tv-raven-list">{decisions.map(decision => <li key={decision.id}>
      <div className="tv-raven-meta">
        Set up by <RavenSetupAuthor {...decision} />
        <TimeAgo at={decision.at} />
      </div>
      {decision.changes.map(change => <p key={change.key}>
        {settingLabel(change.key)}: {change.kind === "pin" && change.from === change.to ? <>checked and pinned <code>{String(change.to)}</code> again</> : <>
          <code>{String(change.from ?? "default") || "none"}</code> to <code>{String(change.to ?? "default") || "none"}</code>
        </>}
      </p>)}
      {decision.undoneAt !== null ? <span>Undone</span> : decision.undoable && <button type="button" className="btn sm" disabled={undo.isPending} onClick={() => void restore(decision.id)}>Undo</button>}
    </li>)}</ul>;
  return <section className="tv-raven lg-card" aria-label="Raven setup decisions">
    {visible.length > 0 && <><h3>Raven setup decisions</h3>{rows(visible)}</>}
    {folded.length > 0 && <details><summary>{visible.length ? "Other raven setup decisions" : "Raven setup decisions"} ({folded.length})</summary>{rows(folded)}</details>}
    {error && <p className="tv-problem" role="alert">Could not undo raven setup: {error}</p>}
  </section>;
}

const keeperThreadLabel = ({ name, threadTitle, threadId }: RavenKeeper) => `${name} · ${threadTitle ?? "Untitled thread"} · ${threadId}`;
export const HOME_THREAD_HELP = "One Keeper thread receives every new raven and hands it to the right Keeper. Other threads with the same character do not receive ravens automatically. Refresh Keeper passes the home to its successor thread.";

export function HomeThreadPicker({ id, current, keepers, home, busy, allowNone = false, save }: {
  id: string; current: string; keepers?: RavenKeeper[]; home?: RavenKeeper | null; busy: boolean; allowNone?: boolean;
  save: (charge: string) => Promise<unknown>;
}) {
  const navigate = useBbNavigate();
  const [selected, setSelected] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const liveHome = keepers?.find(keeper => keeper.charge === current);
  const currentHome = liveHome ?? (home?.charge === current ? home : undefined);
  const candidate = keepers?.find(keeper => keeper.charge === selected);
  const make = async () => {
    setError(null);
    try { await save(selected); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  return <div className="tv-home-thread">
    <p className="tv-home-current">Current home: {currentHome
      ? <><button type="button" className="lnk-btn act" title={keeperThreadLabel(currentHome)} onClick={() => navigate.toThread(currentHome.threadId)}>{keeperThreadLabel(currentHome)}</button>{!liveHome && " (unavailable)"}</>
      : current ? "Unavailable" : "None"}</p>
    <select className="tv-select" id={id} value={selected} title={candidate ? keeperThreadLabel(candidate) : undefined}
      disabled={busy || !keepers || (!keepers.length && !(allowNone && current))} onChange={event => setSelected(event.target.value)}>
      <option value="" disabled={!allowNone}>{allowNone ? "None" : keepers?.length === 0 ? "No live top-level Keepers" : "Choose a Keeper thread"}</option>
      {current && !liveHome && <option disabled value={current}>{currentHome ? keeperThreadLabel(currentHome) : "Current home"} (unavailable)</option>}
      {keepers?.map(keeper => <option key={keeper.threadId} value={keeper.charge}>{keeperThreadLabel(keeper)}</option>)}
    </select>
    {candidate && selected !== current && <p className="tv-home-current">Selected: {keeperThreadLabel(candidate)}</p>}
    <button className="btn sm pri" type="button" disabled={busy || current === selected || (!candidate && !(allowNone && !selected))} onClick={() => void make()}>Save home thread</button>
    {error && <p className="tv-problem" role="alert">{error}</p>}
  </div>;
}

export function RavenHomeForm({ id, home }: { id: string; home: NonNullable<AttentionItem["ravenHome"]> }) {
  const field = useId();
  const [error, setError] = useState<string | null>(null);
  const facts = experimental_useRpcQuery({ contract: rpcContract, method: "ravenFacts", input: null });
  const settings = experimental_useRpcQuery({ contract: settingsContract, method: "settings", input: null });
  const save = experimental_useRpcMutation({ contract: settingsContract, method: "settingsUpdate" });
  const drop = experimental_useRpcMutation({ contract: rpcContract, method: "dropWaitingRaven" });
  const busy = save.isPending || drop.isPending;
  const choose = async (charge: string) => {
    if (!settings.data) return;
    const result = await save.mutate({ revision: settings.data.revision, patch: { ravens: { home: charge } }, why: "Chose the ravens’ home thread." });
    void settings.refetch();
    if (result.code !== "ok") throw new Error(result.problems[0]?.message ?? "Settings changed. Try again.");
  };
  const current = settings.data?.effective.ravens.home ?? "";
  return <div className="tv-raven tv-raven-home">
    <p>{home.count} {home.count === 1 ? "raven" : "ravens"} waiting · Unverified</p>
    {home.line && <blockquote data-content>{home.line}</blockquote>}
    <p data-content>{home.reason}</p><Source link={home.link} />
    <label htmlFor={field}>Home thread</label>
    <p>{HOME_THREAD_HELP}</p>
    <HomeThreadPicker key={current} id={field} current={current} keepers={facts.data?.keepers} home={facts.data?.home} busy={busy || !settings.data} save={choose} />
    <button className="btn sm" type="button" disabled={busy} onClick={() => { setError(null); void drop.mutate({ id }).catch(err => setError(String(err))); }}>Set aside</button>
    {(error || facts.error || settings.error) && <p className="tv-problem" role="alert">{error ?? facts.error?.message ?? settings.error?.message}</p>}
  </div>;
}
