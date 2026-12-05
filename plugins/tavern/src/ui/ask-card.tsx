import { experimental_useRpcMutation, experimental_useRpcQuery, type PluginMessageDirectiveProps,
  type ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { useId, useState } from "react";
import { askId, type AnswerInput, type AskView } from "../core/ask.ts";
import { askRpc } from "../server/rpc.ts";
import { RUN_ONCE } from "../server/guard/card-reply.ts";

const stamp = (at: number) => new Date(at).toLocaleString();
const anchor = (id: string) => `ask-${id}`;

function receipt(ask: AskView) {
  if (ask.status === "withdrawn") return <>Withdrawn: {ask.withdrawnReason}
    {ask.replacedBy && <> · Replaced by <a href={`#${anchor(ask.replacedBy)}`}>ask {ask.replacedBy}</a></>}</>;
  if (ask.status === "expired") return ask.answer ? "Approval expired unused · nothing ran." : "Exact act expired · nothing ran.";
  const answer = ask.answer!;
  const prefix = answer.by === "default" ? "Default applied" : "You answered";
  const label = ask.exact?.state === "used" ? "Used once"
    : ask.exact?.state === "approved" ? `You approved once · until ${stamp(ask.exact.expiresAt!)}`
    : ask.exact?.state === "declined" ? "You declined"
    : `${prefix}: ${answer.text}`;
  return <>{label}{answer.note && <> · {answer.note}</>} · {stamp(answer.at)} · {answer.surface === "slack" ? "answered from Slack" : answer.surface}</>;
}

export function AskCard({ ask, unavailable = false }: { ask: AskView; unavailable?: boolean }) {
  const mutation = experimental_useRpcMutation({ contract: askRpc, method: "ask.answer" });
  const [selected, setSelected] = useState(ask.recommendation);
  const [draft, setDraft] = useState("");
  const [expanded, setExpanded] = useState(true);
  const [sent, setSent] = useState(false);
  const group = useId();

  if (ask.status !== "open") return <p id={anchor(ask.id)} role="status">{receipt(ask)}</p>;
  const blocked = unavailable || mutation.isPending || mutation.error?.code === "conflict";
  const submit = (answer: AnswerInput) => {
    void mutation.mutate({ id: ask.id, version: ask.version, answer }).then((result) => {
      if (result.exact && answer.action === "words") { setDraft(""); setSent(true); }
    }, () => {});
  };
  const note = draft.trim() || undefined;
  const option = selected === null ? undefined : ask.options[selected - 1];
  const submitPlain = () => {
    if (option && selected !== null) submit({ action: "option", option: selected, ...(note && { note }) });
    else if (note) submit({ action: "words", text: note });
  };
  const named = (label: string) => note ? `${label}, with your note` : label;

  return (
    <section id={anchor(ask.id)} aria-label={`Tavern ask from ${ask.asker}`} style={{ overflowWrap: "anywhere" }}
      onKeyDown={(event) => {
        if (ask.exact || !expanded || blocked || !(event.metaKey || event.ctrlKey) || event.key !== "Enter") return;
        event.preventDefault();
        submitPlain();
      }}>
      <strong>{ask.question}</strong>
      <p>{ask.asker} · {stamp(ask.createdAt)} · v{ask.version}</p>
      {!expanded ? <button type="button" onClick={() => setExpanded(true)}>Show ask</button> : <>
        <p>{ask.why}</p>
        {ask.exact ? <>
          <p>Target: {ask.exact.target}. Runs in {ask.exact.actor}.</p>
          <pre style={{ whiteSpace: "pre-wrap" }}>{ask.exact.command}</pre>
          <p>Working directory: <code>{ask.exact.cwd}</code></p>
          {ask.exact.check && <p>Keeper’s check: {ask.exact.check}</p>}
          {ask.exact.canReply && <p>Or reply “yes” or “no” in this thread. Notes and relays never approve.</p>}
        </> : <fieldset>
          <legend>Choose your answer</legend>
          {ask.options.map(({ label, detail }, index) => <label key={index} style={{ display: "block" }}>
            <input type="radio" name={group} checked={selected === index + 1} disabled={blocked}
              onChange={() => setSelected(index + 1)} /> {label}{ask.recommendation === index + 1 && " (recommended)"} · {detail}
          </label>)}
          <label><input type="radio" name={group} checked={selected === null} disabled={blocked}
            onChange={() => setSelected(null)} /> {ask.custom}</label>
        </fieldset>}
        <p>Meanwhile: {ask.meanwhile}</p>
        {ask.defaultAt !== null && <p>Default: {ask.options[ask.recommendation! - 1].label} at {stamp(ask.defaultAt)}.</p>}
        <label style={{ display: "block" }}>
          {ask.exact ? `${ask.custom} (approves nothing on its own)` : option ? `Note for ${ask.asker} (optional)` : ask.custom}
          <textarea value={draft} onChange={(event) => { setDraft(event.target.value); setSent(false); }}
            style={{ display: "block", width: "100%", boxSizing: "border-box" }} />
        </label>
        {ask.exact ? <>
          <button type="button" disabled={blocked} onClick={() => submit({ action: "approve", ...(note && { note }) })}>
            {named(RUN_ONCE)}
          </button>{" "}
          <button type="button" disabled={blocked} onClick={() => submit({ action: "decline", ...(note && { note }) })}>
            {named("Decline")}
          </button>{" "}
          <button type="button" disabled={blocked || !note} onClick={() => note && submit({ action: "words", text: note })}>
            Send to {ask.asker} · approves nothing
          </button>
          {sent && <p role="status">Queued for {ask.asker} · approves nothing; the act is still held.</p>}
        </> : <button type="button" disabled={blocked || (!option && !note)} onClick={submitPlain}>
          {option ? named(`Answer: ${option.label}`) : `Send my answer to ${ask.asker}`}
        </button>}{" "}
        <button type="button" onClick={() => setExpanded(false)}>Not now</button>
        {unavailable && <p role="status">Reconnecting · answer when back.</p>}
        {mutation.error && <p role="alert">{mutation.error.message}</p>}
      </>}
    </section>
  );
}

export function AskDirectiveCard({ attributes, message }: PluginMessageDirectiveProps) {
  const parsed = askId.safeParse(attributes.id);
  return parsed.success ? <AskById id={parsed.data} threadId={message.threadId} /> : null;
}

function AskById({ id, threadId }: { id: string; threadId: string }) {
  const { data, error, isLoading } = experimental_useRpcQuery({ contract: askRpc, method: "ask.get", input: { id, threadId } });
  if (data) return <AskCard key={data.id} ask={data} unavailable={Boolean(error)} />;
  if (error || isLoading) return <p role="status">{error ? "Tavern could not load this ask." : "Loading ask…"}</p>;
  return null;
}

export function HeldAskCard({ threadId }: ExperimentalThreadHeaderRowProps) {
  const { data, error } = experimental_useRpcQuery({ contract: askRpc, method: "ask.get", input: { heldThreadId: threadId } });
  return data ? <AskCard key={data.id} ask={data} unavailable={Boolean(error)} /> : null;
}
