import { experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useRpcMutation } from "../rpc-input.ts";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { QuestView } from "../../core/surfaces-rpc.ts";
import { questName } from "../../core/quest-name.ts";
import { plainWords } from "../../core/plain-words.ts";
import { questRpc, type CompletionProof } from "../../server/rpc.ts";

const actions = ["Replace Keeper", "Rename", "Close", "Drop"] as const;
type Action = typeof actions[number] | "Retire";

export function QuestMenu({ view, unavailable, initialAction, title, controls }: {
  view: QuestView; unavailable: boolean; initialAction?: Action; title?: ReactNode; controls?: ReactNode;
}) {
  const [open, setOpen] = useState(!!initialAction);
  const [action, setAction] = useState<Action | undefined>(initialAction);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const dismiss = () => { setOpen(false); setAction(undefined); toggle.current?.focus(); };
  const { closed, quest } = view.standing;
  if (closed || quest.kind === "home") return title ?? null;
  const choices: readonly Action[] = quest.kind === "outpost" ? ["Replace Keeper", "Retire"] : actions;
  const archived = view.standing.state === "Keeper archived" && quest.kind === "quest";
  return <div className="tv-quest-menu" onKeyDown={event => {
    if (open && event.key === "Escape") { event.stopPropagation(); dismiss(); }
  }}>
    <div className="tv-title-row">
      {title}
      <div className="tv-title-actions">
        {controls}
        {archived && !open && <>
          <button type="button" className="btn" disabled={unavailable} onClick={() => { setAction("Replace Keeper"); setOpen(true); }}>Start a new Keeper</button>
          <button type="button" className="btn" disabled={unavailable} onClick={() => { setAction("Drop"); setOpen(true); }}>Drop quest</button>
        </>}
        <button type="button" className="btn tv-quest-menu-toggle" aria-label={`More ${quest.kind} actions`}
          ref={toggle} aria-expanded={open} aria-controls={id} disabled={unavailable}
          onClick={() => open ? dismiss() : setOpen(true)}>⋯</button>
      </div>
    </div>
    <div id={id} hidden={!open}>
      {open && (action ? <QuestAction key={action} action={action} view={view} dismiss={dismiss} unavailable={unavailable} />
        : <div className="tv-quest-menu-list" role="group" aria-label={quest.kind === "outpost" ? "Outpost actions" : "Quest actions"}>
          {choices.map(name => <button key={name} type="button" className="btn" disabled={unavailable} onClick={() => setAction(name)}>{name === "Retire" ? "Retire outpost" : name}</button>)}
        </div>)}
    </div>
  </div>;
}

function proofLabel(proof: CompletionProof) {
  if (proof.kind === "verdict") return `${proof.checker ? `Verified by ${proof.checker}` : "Verified by a Warden"} · Check ${proof.number}`;
  const state = proof.state === "deployed" ? "Deployed" : proof.state === "deploy-failed" ? "Merged only (deploy failed)" : "Merged";
  return `${state}: ${plainWords(proof.title) || "Quest work"}`;
}

function ProofSource({ proof }: { proof: CompletionProof }) {
  const navigate = useBbNavigate();
  if (proof.kind === "work" && proof.url && /^https?:\/\//i.test(proof.url)) {
    return <a href={proof.url} target="_blank" rel="noopener noreferrer" aria-label={`Open source for ${proofLabel(proof)}`}>Open work source</a>;
  }
  return <a href={`/threads/${encodeURIComponent(proof.threadId)}`} aria-label={`Open thread for ${proofLabel(proof)}`} onClick={event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate.toThread(proof.threadId);
  }}>{proof.kind === "verdict" ? "Open Warden thread" : "Open work thread"}</a>;
}

function QuestAction({ action, view, dismiss, unavailable }: {
  action: Action; view: QuestView; dismiss: () => void; unavailable: boolean;
}) {
  const rename = useRpcMutation({ contract: questRpc, method: "quest.rename" });
  const replace = useRpcMutation({ contract: questRpc, method: "quest.replaceKeeper" });
  const close = useRpcMutation({ contract: questRpc, method: "quest.close" });
  const drop = useRpcMutation({ contract: questRpc, method: "quest.drop" });
  const retire = useRpcMutation({ contract: questRpc, method: "quest.retire" });
  const { quest, keeper } = view.standing;
  const [revision] = useState(keeper.revision);
  const [keeperName] = useState(keeper.name);
  const [name, setName] = useState(quest.name);
  const [reason, setReason] = useState("");
  const [notDone, setNotDone] = useState("");
  const savedProofs = new Map(view.progress?.doneWhen.map(row => [row.id, row.backing?.id]));
  const [evidence, setEvidence] = useState<Record<string, string>>(() =>
    Object.fromEntries(view.plan.doneWhen.map(({ id }) => [id, savedProofs.get(id) ?? "not met"])));
  const [criteria] = useState(view.plan.doneWhen);
  const displayCriteria = action === "Drop" ? view.plan.doneWhen : criteria;
  const showProofs = (action === "Close" || action === "Drop") && displayCriteria.length > 0;
  const proofs = experimental_useRpcQuery({ contract: questRpc, method: "quest.completionProofs", input: { questId: quest.questId }, enabled: showProofs });
  const availableProofs = proofs.data;
  const choices = new Map(availableProofs?.map(proof => [proof.id, proof]));
  const id = useId();
  const pending = rename.isPending || replace.isPending || close.isPending || drop.isPending || retire.isPending;
  const changed = action === "Replace Keeper" ? keeper.revision !== revision
    : action === "Close" && (criteria.length !== view.plan.doneWhen.length || criteria.some((item, i) =>
      item.id !== view.plan.doneWhen[i]?.id || item.text !== view.plan.doneWhen[i]?.text ||
      (availableProofs && evidence[item.id] !== "not met" && !choices.has(evidence[item.id]))));
  const valid = action === "Retire" || (action === "Rename" ? questName.safeParse(name).success
    : !!reason.trim() && (!showProofs || !!availableProofs && !proofs.error) && (action !== "Close" || !!notDone.trim()));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid || pending || unavailable || changed) return;
    const questId = quest.questId;
    const result = action === "Rename" ? rename.mutate({ questId, name })
      : action === "Replace Keeper" ? replace.mutate({ questId, reason, revision })
      : action === "Retire" ? retire.mutate({ questId })
      : action === "Drop" ? drop.mutate({ questId, reason })
      : close.mutate({ questId, summary: reason, notDone, doneWhen: criteria.map(item => ({ id: item.id, evidence: evidence[item.id] })) });
    void result.then(dismiss, () => {});
  };
  const problem = rename.error ?? replace.error ?? close.error ?? drop.error ?? retire.error;
  return <form className="tv-quest-action tv-home-card" aria-labelledby={id} onSubmit={submit}>
    <h3 id={id}>{action === "Replace Keeper" ? `Replace ${keeperName}?` : `${action} ${quest.name}?`}</h3>
    {action === "Rename" ? <label>Quest name
      <input value={name} onChange={event => setName(event.target.value)} required autoFocus />
      {!valid && <span className="m">Use plain words, up to 32 characters.</span>}
    </label> : action === "Retire" ? <p>Stop standing rounds and probes, and release the outpost’s workers. Its records and linked quests stay.</p> : <>
      <p>{action === "Replace Keeper" ? "The new Keeper takes over; the former thread stays in the ledger."
        : action === "Drop" ? "End the quest without claiming completion. Its threads and records stay."
        : "Close the quest with the evidence below. Its threads and records stay."}</p>
      <label>{action === "Close" ? "Summary" : "Reason"}
        <textarea rows={1} value={reason} onChange={event => setReason(event.target.value)} required autoFocus />
      </label>
      {showProofs && (proofs.error ? <p role="alert">Could not load the evidence. <button type="button" className="btn" onClick={() => void proofs.refetch()}>Retry</button></p>
        : !availableProofs ? <p role="status">Loading quest evidence…</p> : displayCriteria.map(item => {
          const selected = choices.get((action === "Close" ? evidence[item.id] : savedProofs.get(item.id)) ?? "");
          return <div className="tv-quest-proof" key={item.id}>
            {action === "Close" ? <label>{item.text}
              <select value={selected?.id ?? "not met"} disabled={changed || pending || unavailable}
                onChange={event => setEvidence({ ...evidence, [item.id]: event.target.value })}>
                <option value="not met">Not met</option>
                {availableProofs.map(proof => <option key={proof.id} value={proof.id}>{proofLabel(proof)}</option>)}
              </select>
            </label> : <p><strong>{item.text}</strong><br />{selected ? proofLabel(selected) : "Not met"}</p>}
            {selected && <ProofSource proof={selected} />}
          </div>;
        }))}
      {action === "Close" && <label>Unfinished work <textarea rows={1} placeholder="List unfinished work or write Nothing"
        value={notDone} onChange={event => setNotDone(event.target.value)} required /></label>}
    </>}
    {changed && <p role="alert">The quest or its evidence changed. Cancel and reopen this form.</p>}
    {problem && <p role="alert">{problem.message}</p>}
    <div className="tv-inline-actions">
      <button type="button" className="btn" disabled={pending} onClick={dismiss}>Cancel</button>
      <button type="submit" className="btn pri" disabled={unavailable || pending || changed || !valid}>
        {pending ? "Working…" : action === "Rename" ? "Save name" : action === "Replace Keeper" ? action : action === "Retire" ? "Retire outpost" : `${action} quest`}
      </button>
    </div>
  </form>;
}
