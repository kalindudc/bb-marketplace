import { experimental_DetailRow as DetailRow, experimental_Icon as Icon, experimental_useRpcQuery, experimental_useSidebarThreads, useBbNavigate, useRealtimeConnectionState, type PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { z } from "zod";
import { askId, RUN_ONCE, type AnswerInput, type AskView, type CharterPreview } from "../core/ask.ts";
import { SETTINGS_CATALOG, SETTINGS_SECTIONS, SETTINGS_TRUST_KEYS, VERIFY_COMMAND_APPROVALS, isSettingKey, sameSetting, type SettingChange, type SettingValue } from "../core/settings.ts";
import { settingsRpc, type pendingSettingsCard } from "../core/settings-rpc.ts";
import { askRpc } from "../server/rpc.ts";
import { setupRpc } from "../core/setup-rpc.ts";
import { PageLink, questPath } from "./page/sidebar.tsx";
import { QuestPeek, type PeekTrigger } from "./page/quest-peek.tsx";
import type { QuestId } from "../core/ids.ts";
import { surfaceQuestId } from "../core/surfaces-rpc.ts";
import { adjacentAskToggle, focusAskToggle } from "./ask-focus.ts";
import { BatchAskSteps, BatchReceipt, forgetBatchDraft } from "./batch-ask.tsx";
import { decisionsRpc, type DecisionAction, type DecisionFailure } from "../core/decisions-rpc.ts";
import { useRpcMutation } from "./rpc-input.ts";
import { CharterWatches, NoProbes } from "./charter-view.tsx";
import { QuestCrest } from "./kit/crest.tsx";
import { ClassIcon } from "./kit/class-icon.tsx";
import "./ask-card.css";

const stamp = (at: number) => new Date(at).toLocaleString();
export function decisionTime(at: number) {
  const date = new Date(at);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : date.toLocaleDateString(undefined, { dateStyle: "medium" });
}
const anchor = (id: string) => `ask-${id}`;

export function RelativeTime({ at }: { at: number }) {
  const date = new Date(at);
  const minutes = Math.trunc((at - Date.now()) / 60_000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const text = Math.abs(minutes) < 60 ? format.format(minutes, "minute")
    : Math.abs(minutes) < 1_440 ? format.format(Math.trunc(minutes / 60), "hour")
    : format.format(Math.trunc(minutes / 1_440), "day");
  return <time dateTime={date.toISOString()} title={stamp(at)}>{text}</time>;
}

const drafts = new Map<string, string>();
const reconnecting = "Reconnecting · answer when back";

function useAnswerUnavailable(unavailable: boolean) {
  return useRealtimeConnectionState() !== "connected" || unavailable;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).trim() || "Unknown error.";

function failureCopy(error: unknown, summary: string): { message: string; details?: string } {
  const detail = errorMessage(error);
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return code === "conflict" || code === "not_found" || code === "forbidden" ? { message: detail }
    : { message: summary, details: detail };
}

function useDecisionReport(kind: DecisionFailure["kind"], id: string | undefined) {
  const report = useRpcMutation({ contract: decisionsRpc, method: "decisions.reportFailure" });
  return (action: DecisionAction, error: unknown) => {
    if (id) void report.mutate({ kind, id, action, message: errorMessage(error) }).catch(() => {
      console.warn("Tavern could not report a decision card failure.");
    });
  };
}

function DecisionCard({ id, title, summary, byline, defaultExpanded, children, row, details, anchorThread, panel, focusOnOpen, shortcuts, mark, peek }: {
  id: string; title: string; summary: string; byline: ReactNode; defaultExpanded: boolean;
  children: ReactNode | ((collapse: () => void) => ReactNode); row?: ReactNode; details?: ReactNode; mark?: ReactNode;
  anchorThread?: string; panel?: boolean; focusOnOpen?: boolean; peek?: QuestId;
  shortcuts?: { choices: number; pick: (index: number) => void; submit?: () => void };
}) {
  const [choice, setChoice] = useState<boolean>();
  const expanded = choice ?? defaultExpanded;
  const heading = useId();
  const body = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (focusOnOpen && toggle.current) focusAskToggle(toggle.current); }, [focusOnOpen]);
  const collapse = () => { setChoice(false); toggle.current?.focus(); };
  const button = (trigger?: PeekTrigger) => <button {...trigger} ref={node => { toggle.current = node; trigger?.ref(node); }}
    type="button" className="tv-ask-toggle" aria-expanded={expanded} aria-controls={body}
    aria-keyshortcuts={expanded && shortcuts ? `J K ${Array.from({ length: shortcuts.choices }, (_, i) => i + 1).join(" ")}${shortcuts.submit ? " Meta+Enter" : ""}` : "J K"} onClick={() => setChoice(!expanded)}>
    {!row && (mark ?? <span className="tv-ask-dot" aria-hidden="true" />)}
    {row ?? <span>{expanded ? title : `Tavern needs you: ${summary}`}</span>}
    <Icon name="ChevronDown" className="tv-ask-chevron" aria-hidden="true" />
  </button>;
  return <section id={panel ? undefined : anchor(id)} className="tavern tv-ask-card" aria-labelledby={heading}
    data-tavern-thread={anchorThread} data-tavern-ask={anchorThread ? id : undefined}
    data-motion-row={id} data-motion-hold={expanded || undefined} onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      const modified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
      if (event.key === "Enter" && modified) {
        event.preventDefault();
        event.stopPropagation();
        if (expanded && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.repeat) shortcuts?.submit?.();
        return;
      }
      if (modified || (event.target as HTMLElement).closest("textarea, input:not([type=radio]), [contenteditable]")) return;
      const key = event.key.toLowerCase();
      if (key === "j" || key === "k") {
        const next = adjacentAskToggle(event.currentTarget, key === "j" ? 1 : -1);
        if (!next) return;
        event.preventDefault();
        event.stopPropagation();
        focusAskToggle(next);
      } else if (expanded && shortcuts && /^[1-4]$/.test(key) && Number(key) <= shortcuts.choices) {
        event.preventDefault();
        event.stopPropagation();
        shortcuts.pick(Number(key));
      }
    }}>
    {peek ? <QuestPeek questId={peek}>{trigger => <h3 id={heading} data-peek-row>{button(trigger)}</h3>}</QuestPeek>
      : <h3 id={heading}>{button()}</h3>}
    <div id={body} className="tv-ask-body" hidden={!expanded}>
      {byline && <p className="tv-ask-byline">{byline}</p>}
      {expanded && details}
      {typeof children === "function" ? children(collapse) : children}
    </div>
  </section>;
}

export function SetupHoldCard({ threadId }: { threadId: string }) {
  const query = experimental_useRpcQuery({ contract: setupRpc, method: "setup.hold", input: { threadId } });
  const decision = useRpcMutation({ contract: setupRpc, method: "setup.answerHold" });
  const [receipt, setReceipt] = useState<{ approved: boolean }>();
  const row = query.data;
  const report = useDecisionReport("setup", row?.id);
  const unavailable = useAnswerUnavailable(!!query.error);
  if (!row) return receipt ? <DecisionResult>{receipt.approved ? "Approved once. Ask the agent to retry the exact act." : "You declined."}</DecisionResult> : null;
  const answer = (approve: boolean) => void decision.mutate({ threadId, id: row.id, approve }).then(setReceipt,
    error => report(approve ? "approve" : "decline", error));
  return <DecisionCard key={row.id} id={row.id} title="Review a held setup act" summary="review a held setup act"
    defaultExpanded={false} byline="Tavern setup" anchorThread={threadId}>
    <p>The act stays stopped until you decide.</p>
    <dl className="tv-ask-details">
      <DetailRow label="Target" align="start">{row.target}</DetailRow>
      <DetailRow label="Working directory" align="start"><code>{row.cwd}</code></DetailRow>
    </dl>
    <pre className="tv-ask-command">{row.command}</pre>
    <div className="tv-setting-actions">
      <button className="btn pri" type="button" disabled={decision.isPending || unavailable} onClick={() => answer(true)}>{RUN_ONCE}</button>
      <button className="btn" type="button" disabled={decision.isPending || unavailable} onClick={() => answer(false)}>Decline</button>
    </div>
    {unavailable && <p role="status">{reconnecting}</p>}
    {decision.error && <DecisionError error={decision.error} summary="Tavern could not save your setup decision." />}
  </DecisionCard>;
}

function DecisionResult({ children, error, focus, id, context, details, body, announce = true }: {
  children: ReactNode; body?: ReactNode; error?: boolean; focus?: boolean; id?: string; context?: ReactNode; details?: string; announce?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focus) ref.current?.focus(); }, [focus]);
  return <div id={id && anchor(id)} ref={ref} className="tavern tv-ask-result" role={error ? "alert" : announce ? "status" : undefined} tabIndex={-1}>
    {context && <div className="tv-ask-result-context">{context}</div>}
    <p>{children}</p>
    {body}
    {details && <details><summary>Error details</summary><pre className="tv-ask-command">{details}</pre></details>}
  </div>;
}

function DecisionError({ error, summary }: { error: unknown; summary: string }) {
  const copy = failureCopy(error, summary);
  return <DecisionResult error focus details={copy.details}>{copy.message}</DecisionResult>;
}

function receipt(ask: AskView) {
  if (ask.status === "withdrawn") return <>Withdrawn: {ask.withdrawnReason}
    {ask.replacedBy && <> · Replaced by <PageLink path={questPath(ask.questId, ask.replacedBy)}>a new ask</PageLink></>}</>;
  if (ask.exact?.refusal) return `Refused at use: ${ask.exact.refusal.reason}`;
  if (ask.status === "expired") return ask.answer ? "Approval expired unused · nothing ran." : "Exact act expired · nothing ran.";
  const answer = ask.answer!;
  if (answer.batch) return `You answered ${answer.batch.length} questions · ${decisionTime(answer.at)}${answer.surface === "slack" ? " · answered from Slack" : ""}`;
  const prefix = answer.by === "default" ? "Default applied" : "You answered";
  const label = ask.exact?.state === "used" ? "Used once"
    : ask.exact?.state === "approved" ? `You approved once · expires ${new Date(ask.exact.expiresAt!).toLocaleString(undefined, {
      ...(new Date(ask.exact.expiresAt!).toDateString() !== new Date().toDateString() && { dateStyle: "medium" }),
      timeStyle: "short",
    })}`
    : ask.exact?.state === "declined" ? "You declined"
    : `${prefix}${answer.by === "user" && answer.option === undefined ? " in your words" : ""}: ${answer.text}`;
  return <>{label}{answer.note && <> · {answer.note}</>} · {decisionTime(answer.at)}{answer.surface === "slack" && " · answered from Slack"}
    {ask.effectFailure && <> · Not applied: {ask.effectFailure}</>}</>;
}

function MergeHead({ ask }: { ask: AskView }) {
  const { data, error } = experimental_useRpcQuery({ contract: askRpc, method: "ask.get", input: { id: ask.id } });
  const head = data?.exact?.headCheck ?? ask.exact?.headCheck;
  return <p className="m" role="status">Merge head: {error || head?.state === "unavailable" ? "Could not read the current head"
    : head?.state === "checked" ? `Checked ${head.sha}` : head?.state === "changed" ? "Head changed since check"
    : data || head ? "Not checked" : "Reading check…"}</p>;
}

function CharterDetails({ charter, title }: { charter: CharterPreview; title?: string }) {
  return <section className="tv-ask-charter">
    {title && <h3>{title}</h3>}
    <p>{charter.instructions}</p>
    {charter.paths.length + charter.projects.length + charter.links.length > 0 && <div>
      <strong>Watches:</strong>
      <CharterWatches {...charter} />
    </div>}
    <div><strong>Checks:</strong>{charter.probes.length ? <ul>
      {charter.probes.map(({ path, approved }) => <li key={path}><code>{path}</code> · {approved ? "Approved" : "Not approved"}</li>)}
    </ul> : <NoProbes />}</div>
  </section>;
}

function OutpostProposal({ next, previous }: NonNullable<AskView["outpost"]>) {
  return <>
    {previous ? <CharterDetails charter={previous} title="Before" />
      : previous === null && <p>The previous charter is no longer available.</p>}
    <CharterDetails charter={next} title={previous !== undefined ? "After" : undefined} />
  </>;
}

export function AskCard({ ask, unavailable = false, defaultExpanded = true, row, onResolved, heldStep, anchorThread, panel, via, focusOnOpen }: {
  ask: AskView; unavailable?: boolean; defaultExpanded?: boolean; row?: ReactNode;
  onResolved?: (receipt: AskView) => void; heldStep?: number; anchorThread?: string; panel?: boolean; via?: string; focusOnOpen?: boolean;
}) {
  const mutation = useRpcMutation({ contract: askRpc, method: "ask.answer" });
  const report = useDecisionReport("ask", ask.id);
  const offline = useAnswerUnavailable(unavailable);
  const entry = useRef<HTMLDivElement>(null);
  const focusReceipt = useRef(false);
  const [selected, setSelected] = useState(ask.recommendation);
  const [draft, setDraft] = useState(drafts.get(ask.id) ?? "");
  const changeDraft = (value: string) => {
    setDraft(value);
    if (value) drafts.set(ask.id, value);
    else drafts.delete(ask.id);
  };
  const [sent, setSent] = useState(false);
  const [answered, setAnswered] = useState<AskView>();
  const group = useId();

  const closed = ask.status !== "open" ? ask : answered;
  const blocked = offline || mutation.isPending || !ask.questions && mutation.error?.code === "conflict";
  const submit = (answer: AnswerInput) => {
    if (blocked) return;
    void mutation.mutate({ id: ask.id, version: ask.version, answer }).then((result) => {
      if (result.exact && answer.action === "words") { changeDraft(""); setSent(true); }
      else if (result.status !== "open") {
        drafts.delete(ask.id);
        if (result.questions) forgetBatchDraft(ask);
        if (onResolved) onResolved(result);
        else {
          const card = entry.current?.querySelector<HTMLElement>(".tv-ask-card");
          if (card && (card.contains(card.ownerDocument.activeElement) || card.ownerDocument.activeElement === card.ownerDocument.body)) {
            const next = adjacentAskToggle(card, 1) ?? adjacentAskToggle(card, -1);
            if (next) focusAskToggle(next);
            else focusReceipt.current = true;
          }
          setAnswered(result);
        }
      }
    }, error => report(answer.action === "option" ? `option-${answer.option}` as DecisionAction : answer.action, error));
  };
  const note = draft.trim() || undefined;
  const option = selected === null ? undefined : ask.options[selected - 1];
  const submitPlain = () => {
    if (option && selected !== null) submit({ action: "option", option: selected, ...(note && { note }) });
    else if (note) submit({ action: "words", text: note });
  };
  const named = (label: string) => note ? `${label}, with your note` : label;
  const noteLabel = ask.exact ? `${ask.custom} (approves nothing on its own)` : option ? `Note for ${ask.asker} (optional)` : ask.custom;

  const revision = ask.version > 1 ? `v${ask.version}` : null;
  const title = ask.exact?.summary ?? ask.question;
  const production = ask.exact?.production;
  const scope = production?.scope;
  return <div ref={entry}>
    {!closed && <DecisionCard id={ask.id} title={title} summary={panel ? title : ask.exact ? "review a held act" : "answer an ask"}
    byline={row ? revision : <>{ask.identity && <><ClassIcon job={ask.identity.job} size={16} /> </>}{ask.asker}{via && ` via ${via}`} · <RelativeTime at={ask.createdAt} />{revision && ` · ${revision}`}</>}
    defaultExpanded={defaultExpanded} row={row} anchorThread={anchorThread} panel={panel} focusOnOpen={focusOnOpen}
    peek={surfaceQuestId.safeParse(ask.questId).data} mark={ask.identity && <QuestCrest questId={ask.questId} kind={ask.identity.kind} />}
    shortcuts={ask.exact || ask.questions || blocked ? undefined : {
      choices: ask.options.length + 1, pick: index => setSelected(index > ask.options.length ? null : index),
      submit: ask.hasEffect ? undefined : submitPlain,
    }}
    details={<>{ask.outpost ? <OutpostProposal {...ask.outpost} /> : !production && !ask.questions && <p>{ask.why}</p>}
      {ask.exact?.kind === "merge" && <MergeHead ask={ask} />}</>}>
    {collapse => <>
    {ask.questions ? <BatchAskSteps key={ask.version} ask={ask} blocked={blocked} submit={submit} collapse={collapse} /> : <>
    {heldStep !== undefined && !row && <p className="tv-ask-byline">holds step {heldStep}</p>}
    {ask.exact ? <>
      <dl className="tv-ask-details">
        {!scope && <DetailRow label="Target" align="start">{ask.exact.target}</DetailRow>}
        {scope && ("context" in scope ? <>
          <DetailRow label="Context" align="start">{scope.context ?? "Not specified"}</DetailRow>
          <DetailRow label="Namespace" align="start">{scope.namespace ?? "Not specified"}</DetailRow>
          {scope.override && <DetailRow label="Cluster or server override" align="start">{scope.override}</DetailRow>}
        </> : <>
          <DetailRow label="Workspace" align="start">{scope.workspace ?? "Not specified"}</DetailRow>
          <DetailRow label="Directory" align="start"><code>{scope.directory}</code></DetailRow>
        </>)}
        <DetailRow label="Runs in" align="start"><Requester threadId={ask.exact.actor} label="Open acting thread" /></DetailRow>
        {(!scope || "context" in scope || scope.directory !== ask.exact.cwd) &&
          <DetailRow label="Working directory" align="start"><code>{ask.exact.cwd}</code></DetailRow>}
        {production && <DetailRow label="Permission" align="start">Once · expires {production.minutes} min after approval</DetailRow>}
      </dl>
      <pre className="tv-ask-command">{ask.exact.command}</pre>
      {ask.exact.rollback && <>
        <p>Keeper's rollback note (not checked by Tavern): for the failed deploy of {ask.exact.rollback.item} to {ask.exact.rollback.environment} (as the forge reported it).
          {ask.exact.rollback.url && <> <a href={ask.exact.rollback.url} target="_blank" rel="noreferrer">View deploy</a></>}
        </p>
        <p>Keeper's undo (not checked, not run)</p>
        <pre className="tv-ask-command">{ask.exact.rollback.undo}</pre>
      </>}
      {ask.exact.review ? <>
        <p>Keeper’s check (not checked by Tavern)</p>
        <dl className="tv-ask-details">
          <DetailRow label="What it changes" align="start">{ask.exact.review.change}</DetailRow>
          <DetailRow label="Why" align="start">{ask.exact.review.why}</DetailRow>
        </dl>
        <p>Undo</p>
        <pre className="tv-ask-command">{ask.exact.review.undo}</pre>
      </> : ask.exact.check ? <p>Keeper’s check (not checked by Tavern): {ask.exact.check}</p>
        : production && <p>Waiting for the Keeper’s check</p>}
      {ask.exact.canReply && <p>Or reply “yes” or “no” {row || (!anchorThread && panel) || (anchorThread && anchorThread !== ask.threadId) ? <>in <Requester threadId={ask.threadId} label="the Keeper’s thread" /></> : "in this thread"}. Notes and relays never approve.</p>}
    </> : <fieldset className="tv-ask-options">
      <legend>Choose your answer</legend>
      {ask.options.map(({ label, detail }, index) => <label key={index}>
        <input type="radio" name={group} checked={selected === index + 1} disabled={blocked}
          onChange={() => setSelected(index + 1)} />
        <span className="tv-option-number" aria-hidden="true">{index + 1}</span>
        <span className="tv-option-copy">
          <strong>{label}{ask.recommendation === index + 1 && <>
            {" "}<span className="tv-option-check" aria-hidden="true">✓</span><span className="sr">(recommended)</span>
          </>}</strong>
          <span className="tv-option-effect">{detail}</span>
        </span>
      </label>)}
      <label><input type="radio" name={group} checked={selected === null} disabled={blocked}
        onChange={() => setSelected(null)} />
        <span className="tv-option-number" aria-hidden="true">✎</span><strong>{ask.custom}</strong>
      </label>
    </fieldset>}
    {!ask.exact && !ask.outpost && <details><summary>Answer in the Keeper’s thread instead</summary>
      <p>Start your reply with <code data-source="true">answer {ask.id} v{ask.version}:</code> followed by your answer. To pick an option,
        add <code>option</code> and its number before the colon.</p>
    </details>}
    <p>Meanwhile: {ask.meanwhile}</p>
    {ask.defaultAt !== null && <p>{ask.asker} goes with {ask.options[ask.recommendation! - 1].label} at {decisionTime(ask.defaultAt)} unless you answer.</p>}
    <label className="tv-ask-note">
      {noteLabel}
      <textarea aria-label={noteLabel} rows={1} value={draft} onChange={(event) => { changeDraft(event.target.value); setSent(false); }} />
    </label>
    <div className="tv-ask-actions" aria-describedby={offline ? `${group}-reconnect` : undefined}>
      {ask.exact ? <>
        <button type="button" className="btn pri" disabled={blocked} onClick={() => submit({ action: "approve", ...(note && { note }) })}>
          {named(RUN_ONCE)}
        </button>
        <button type="button" className="btn" disabled={blocked} onClick={() => submit({ action: "decline", ...(note && { note }) })}>
          {named("Decline")}
        </button>
        <button type="button" className="btn" disabled={blocked || !note} onClick={() => note && submit({ action: "words", text: note })}>
          Send to {ask.asker} · approves nothing
        </button>
      </> : <button type="button" className="btn pri" disabled={blocked || (!option && !note)} onClick={submitPlain}>
        {option ? named(`Answer: ${option.label}`) : `Send my answer to ${ask.asker}`}
      </button>}
      <button type="button" className="btn ghost" onClick={collapse}>Not now</button>
    </div>
    </>}
    {mutation.isPending && <p role="status">Sending your answer…</p>}
    {sent && <DecisionResult focus>Queued for {ask.asker} · approves nothing; the act is still held.</DecisionResult>}
    {offline && <p role="status" id={`${group}-reconnect`}>{reconnecting}</p>}
    {mutation.error && <DecisionError error={mutation.error} summary="Tavern could not send your answer." />}
    </>}
    </DecisionCard>}
    <div aria-live="polite" aria-atomic="true">
      {closed && <DecisionResult id={panel ? undefined : ask.id} announce={false} focus={focusReceipt.current} context={row ?? <strong>{ask.question}</strong>}
        body={closed.answer?.batch && <BatchReceipt answers={closed.answer.batch} />}>
        {receipt(closed)}
      </DecisionResult>}
    </div>
  </div>;
}

export function AskWithReceipt({ ask, accepted, removed, unavailable, ...props }: ComponentProps<typeof AskCard> & { accepted?: AskView; removed: boolean }) {
  const { data } = experimental_useRpcQuery({ contract: askRpc, method: "ask.get", input: { id: ask.id }, enabled: !!accepted || removed });
  if (removed && !accepted && data?.status === "open") return null;
  return <AskCard {...props} ask={data && data.status !== "open" ? data : accepted ?? ask} unavailable={unavailable || removed} />;
}

export type SettingsDecision = z.output<typeof pendingSettingsCard>;

export function SettingsReceipt({ id, message, error, focus, context, details }: {
  id?: string; message: string; error?: boolean; focus?: boolean; context?: ReactNode; details?: string;
}) {
  return <DecisionResult id={id} error={error} focus={focus} context={context} details={details}>{message}</DecisionResult>;
}

function SettingValueText({ value, homeDir }: { value: SettingValue; homeDir?: string }) {
  if (value === "") return <em>blank</em>;
  if (typeof value === "boolean") return <span>{value ? "On" : "Off"}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <em>none</em>;
    if (value.every(item => typeof item === "string")) return <span>{value.join(", ")}</span>;
  }
  if (typeof value !== "string") return <code>{JSON.stringify(value)}</code>;
  const base = homeDir?.slice(0, -1);
  const path = homeDir && base && (value === base || value.startsWith(homeDir)) ? `~${value.slice(base.length)}` : value;
  return <code>{path}</code>;
}

function Requester({ threadId, thread, label }: { threadId: string; thread?: { title: string | null; projectId: string | null }; label?: string }) {
  const navigate = useBbNavigate();
  const path = thread?.projectId ? `/projects/${encodeURIComponent(thread.projectId)}` : "";
  return <a href={`${path}/threads/${encodeURIComponent(threadId)}`} onClick={event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate.toThread(threadId);
  }}>{label || thread?.title?.trim() || "the requesting thread"}</a>;
}

function PinChange({ file }: { file: NonNullable<SettingsDecision["files"]>[number] }) {
  const { path, before, after, problem } = file;
  if (!after) return <p><code>{path}</code> could not be checked: {problem} Apply cannot re-pin it yet.</p>;
  if (!before) return <p><code>{path}</code> is not pinned: {after.sha256.slice(0, 8)}, mode {after.mode.toString(8)}; Apply pins it.</p>;
  return <p><code>{path}</code> changed since it was pinned: {before.sha256.slice(0, 8)} to {after.sha256.slice(0, 8)}
    {before.mode !== after.mode && <> (mode {before.mode.toString(8)} to {after.mode.toString(8)})</>}; Apply re-pins it.</p>;
}

export function SettingsChangeDetails({ changes, homeDir, files }: { changes: SettingChange[]; homeDir?: string; files?: SettingsDecision["files"] }) {
  const first = changes[0]?.after;
  const shareValue = first !== undefined && changes.length > 1 && changes.every(({ after }) => sameSetting(after, first));
  return <dl className="tv-ask-details tv-ask-changes">
      {changes.map(({ key, before, after }) => {
        const setting = isSettingKey(key) ? SETTINGS_CATALOG[key] : undefined;
        const label = setting ? `${setting.label} (${SETTINGS_SECTIONS[setting.section]})` : `Unrecognized setting (${key})`;
        return <DetailRow key={key} align="start" label={<>{label}
          {SETTINGS_TRUST_KEYS.includes(key) && <span className="tv-ask-trust">trust setting</span>}</>}>
          From <SettingValueText value={before} homeDir={homeDir} />
          {!shareValue && <> to <SettingValueText value={after} homeDir={homeDir} /></>}
          {files?.filter(file => file.key === key).map((file, index) => <PinChange key={index} file={file} />)}
        </DetailRow>;
      })}
      {shareValue && first !== undefined && <DetailRow align="start" label="New value for all changes">
        <SettingValueText value={first} homeDir={homeDir} />
      </DetailRow>}
    </dl>;
}

export function SettingsAsk({ ask, unavailable, settled, thread, defaultExpanded, row, anchorThread, panel, focusOnOpen }: {
  ask: SettingsDecision; unavailable: boolean; settled: (message: string, error?: boolean, details?: string) => void;
  thread?: ComponentProps<typeof Requester>["thread"]; defaultExpanded: boolean; row?: ReactNode; anchorThread?: string; panel?: boolean; focusOnOpen?: boolean;
}) {
  const mutation = useRpcMutation({ contract: settingsRpc, method: "settings.answer" });
  const report = useDecisionReport("settings", ask.id);
  const offline = useAnswerUnavailable(unavailable);
  const blocked = mutation.isPending || offline;
  const confirm = (action: "approve" | "decline") => {
    if (blocked) return;
    void mutation.mutate({ id: ask.id, version: ask.version, pinReview: ask.pinReview, answer: { action } }).then(
      ({ applied }) => settled(applied ? "Settings changes applied." : "Settings changes declined."),
      (error: unknown) => {
        report(action === "approve" ? "apply" : "decline", error);
        const { message, details } = failureCopy(error, action === "approve" ? "Tavern could not apply those settings." : "Tavern could not decline those settings.");
        settled(message, true, details);
      });
  };
  const count = ask.changes.length;
  const subject = count === 1 ? "1 Tavern setting" : `${count} Tavern settings`;
  return <DecisionCard id={ask.id} title={`Apply ${subject}?`} summary={`apply ${count} ${count === 1 ? "setting" : "settings"}`}
    byline={row ? null : <>{ask.threadId
      ? <>Requested by <Requester threadId={ask.threadId} thread={thread} /></> : ask.files?.length && ask.changes.every(({ before, after }) => sameSetting(before, after)) ? VERIFY_COMMAND_APPROVALS : "Tavern settings draft"} · <RelativeTime at={ask.createdAt} /></>}
    defaultExpanded={defaultExpanded} row={row} anchorThread={anchorThread} panel={panel} focusOnOpen={focusOnOpen}>
    {row && ask.threadId && <p><Requester threadId={ask.threadId} thread={thread} label="Open requesting thread" /></p>}
    <SettingsChangeDetails changes={ask.changes} homeDir={ask.homeDir} files={ask.files} />
    <div className="tv-ask-actions">
      <button type="button" className="btn pri" disabled={blocked} onClick={() => confirm("approve")}>Apply changes</button>
      <button type="button" className="btn" disabled={blocked} onClick={() => confirm("decline")}>Decline</button>
    </div>
    {mutation.isPending && <p role="status">Saving your decision…</p>}
    {offline && <p role="status">{reconnecting}</p>}
  </DecisionCard>;
}

export function SettingsAsks({ threadId, focusAsk }: { threadId?: string; focusAsk?: string }) {
  const query = experimental_useRpcQuery({ contract: settingsRpc, method: "settings.pending", input: threadId ? { threadId } : {} });
  const [notice, setNotice] = useState<{ id: string; message: string; error: boolean; details?: string }>();
  const { threads } = experimental_useSidebarThreads();
  const decisions = query.data?.filter(ask => notice?.error || notice?.id !== ask.id) ?? [];
  if (!decisions.length && !notice && (!query.error || threadId)) return null;
  const defaultExpanded = decisions.length === 1;
  return <div className="tv-ask-list">
    {decisions.map(ask => <SettingsAsk key={ask.id} ask={ask} unavailable={!!query.error}
      thread={threads.find(thread => thread.id === ask.threadId)} defaultExpanded={defaultExpanded || !ask.threadId}
      focusOnOpen={ask.id === focusAsk} settled={(message, error = false, details) => setNotice({ id: ask.id, message, error, details })} />)}
    {query.error && <p className="tavern tv-ask-result" role="alert">Could not load pending settings changes. <button type="button" className="btn" onClick={() => void query.refetch()}>Retry</button></p>}
    {notice && <SettingsReceipt key={notice.id} id={notice.error ? undefined : notice.id} error={notice.error} focus message={notice.message} details={notice.details} />}
  </div>;
}

export function AskDirectiveCard({ attributes, message }: PluginMessageDirectiveProps) {
  const parsed = askId.safeParse(attributes.id);
  return parsed.success ? <AskById id={parsed.data} threadId={message.threadId} /> : null;
}

export function AskById({ id, threadId, panel, focusOnOpen }: { id: string; threadId?: string; panel?: boolean; focusOnOpen?: boolean }) {
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: askRpc, method: "ask.get", input: { id, ...(threadId && { threadId }) } });
  if (data) return <AskCard key={data.id} ask={data} unavailable={Boolean(error)} anchorThread={threadId} panel={panel} focusOnOpen={focusOnOpen} />;
  if (error || isLoading) return <p role="status">{error ? "Tavern could not load this ask." : "Loading ask…"}</p>;
  return panel ? <p>This ask is no longer available.</p> : null;
}
