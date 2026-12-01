import { experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useId, useState, type CSSProperties } from "react";
import { rpcContract } from "../../shared/contract";
import { httpsLink, ravenId, type Raven } from "../../shared/raven";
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
    {raven.matchedQuestIds.length > 0 && <div className="tv-raven-links" aria-label="Matched quests">{raven.matchedQuestIds.map((id, index) => <button type="button" key={id} className="btn sm" onClick={() => navigate.toPluginPanel("tavern", { subPath: `quest/${id}` })}>Matched quest{raven.matchedQuestIds.length > 1 ? ` ${index + 1}` : ""}</button>)}</div>}
    <div className="tv-raven-links"><Source link={raven.link} />{raven.links.filter(link => link !== raven.link).map((link, i) => <Source key={link} link={link} label={`Context link ${i + 1}`} />)}</div>
    {raven.outcome && <p><strong>Outcome:</strong> <span data-content>{raven.outcome}</span></p>}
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
      {raven.outcome && <p data-content>{raven.outcome}</p>}<Source link={raven.link} />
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

export function RavenHomeForm({ id, home }: { id: string; home: NonNullable<AttentionItem["ravenHome"]> }) {
  const field = useId();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const facts = experimental_useRpcQuery({ contract: rpcContract, method: "ravenFacts", input: null });
  const settings = experimental_useRpcQuery({ contract: settingsContract, method: "settings", input: null });
  const save = experimental_useRpcMutation({ contract: settingsContract, method: "settingsUpdate" });
  const drop = experimental_useRpcMutation({ contract: rpcContract, method: "dropWaitingRaven" });
  const busy = save.isPending || drop.isPending;
  const make = async () => {
    if (!selected || !settings.data) return;
    setError(null);
    try {
      const result = await save.mutate({ revision: settings.data.revision, patch: { ravens: { home: selected } }, why: "Chose the ravens’ home Keeper." });
      if (result.code !== "ok") { setError(result.problems[0]?.message ?? "Settings changed. Try again."); await settings.refetch(); }
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  return <div className="tv-raven tv-raven-home">
    <p>{home.count} {home.count === 1 ? "raven" : "ravens"} waiting · Unverified</p>
    {home.line && <blockquote data-content>{home.line}</blockquote>}
    <p data-content>{home.reason}</p><Source link={home.link} />
    <label htmlFor={field}>Home Keeper</label>
    <select className="tv-select" id={field} value={selected} disabled={busy || !facts.data?.keepers.length} onChange={event => setSelected(event.target.value)}>
      <option value="">{facts.data?.keepers.length === 0 ? "No top-level Keepers" : "Choose a Keeper"}</option>
      {facts.data?.keepers.map(keeper => <option key={keeper.charge} value={keeper.charge}>{keeper.name}</option>)}
    </select>
    <p>The home Keeper takes these ravens and later ones with no clear match. Nothing starts when you set this raven aside.</p>
    <div className="tv-raven-links">
      <button className="btn sm pri" type="button" disabled={busy || !selected || !settings.data} onClick={() => void make()}>Make home</button>
      <button className="btn sm" type="button" disabled={busy} onClick={() => { setError(null); void drop.mutate({ id }).catch(err => setError(String(err))); }}>Set aside</button>
    </div>
    {(error || facts.error || settings.error) && <p className="tv-problem" role="alert">{error ?? facts.error?.message ?? settings.error?.message}</p>}
  </div>;
}
