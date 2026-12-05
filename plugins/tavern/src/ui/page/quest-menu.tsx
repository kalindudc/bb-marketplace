import { experimental_useRpcMutation } from "@get-bb/plugin-sdk/app";
import { useId, useRef, useState, type FormEvent } from "react";
import type { QuestView } from "../../core/surfaces-rpc.ts";
import { questName } from "../../core/quest-name.ts";
import { questRpc } from "../../server/rpc.ts";

const actions = ["Replace Keeper", "Rename", "Close", "Drop"] as const;
type Action = typeof actions[number] | "Retire";

export function QuestMenu({ view, unavailable, initialAction }: { view: QuestView; unavailable: boolean; initialAction?: Action }) {
  const [open, setOpen] = useState(!!initialAction);
  const [action, setAction] = useState<Action | undefined>(initialAction);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const dismiss = () => { setOpen(false); setAction(undefined); toggle.current?.focus(); };
  const { closed, quest } = view.standing;
  if (closed || quest.kind === "home") return null;
  const choices: readonly Action[] = quest.kind === "outpost" ? ["Replace Keeper", "Retire"] : actions;
  const archived = view.standing.state === "Keeper archived" && quest.kind === "quest";
  return <div className="tv-quest-menu" onKeyDown={event => {
    if (open && event.key === "Escape") { event.stopPropagation(); dismiss(); }
  }}>
    {archived && !open && <div className="tv-inline-actions">
      <button type="button" className="btn" disabled={unavailable} onClick={() => { setAction("Replace Keeper"); setOpen(true); }}>Start a new Keeper</button>
      <button type="button" className="btn" disabled={unavailable} onClick={() => { setAction("Drop"); setOpen(true); }}>Drop quest</button>
    </div>}
    <button type="button" className="btn tv-quest-menu-toggle" aria-label={`More ${quest.kind} actions`}
      ref={toggle} aria-expanded={open} aria-controls={id} disabled={unavailable}
      onClick={() => open ? dismiss() : setOpen(true)}>⋯</button>
    <div id={id} hidden={!open}>
      {open && (action ? <QuestAction key={action} action={action} view={view} dismiss={dismiss} unavailable={unavailable} />
        : <div className="tv-quest-menu-list" role="group" aria-label={quest.kind === "outpost" ? "Outpost actions" : "Quest actions"}>
          {choices.map(name => <button key={name} type="button" className="btn" disabled={unavailable} onClick={() => setAction(name)}>{name === "Retire" ? "Retire outpost" : name}</button>)}
        </div>)}
    </div>
  </div>;
}

function QuestAction({ action, view, dismiss, unavailable }: {
  action: Action; view: QuestView; dismiss: () => void; unavailable: boolean;
}) {
  const rename = experimental_useRpcMutation({ contract: questRpc, method: "quest.rename" });
  const replace = experimental_useRpcMutation({ contract: questRpc, method: "quest.replaceKeeper" });
  const close = experimental_useRpcMutation({ contract: questRpc, method: "quest.close" });
  const drop = experimental_useRpcMutation({ contract: questRpc, method: "quest.drop" });
  const retire = experimental_useRpcMutation({ contract: questRpc, method: "quest.retire" });
  const { quest, keeper } = view.standing;
  const [revision] = useState(keeper.revision);
  const [keeperName] = useState(keeper.name);
  const [name, setName] = useState(quest.name);
  const [reason, setReason] = useState("");
  const [notDone, setNotDone] = useState("");
  const [evidence, setEvidence] = useState<Record<string, string>>(() =>
    Object.fromEntries(view.plan.doneWhen.map(({ id }) => [id, view.progress?.doneWhen.find(row => row.id === id)?.backing?.id ?? "not met"])));
  const [criteria] = useState(view.plan.doneWhen);
  const id = useId();
  const pending = rename.isPending || replace.isPending || close.isPending || drop.isPending || retire.isPending;
  const changed = action === "Replace Keeper" ? keeper.revision !== revision
    : action === "Close" && (criteria.length !== view.plan.doneWhen.length || criteria.some((item, i) =>
      item.id !== view.plan.doneWhen[i]?.id || item.text !== view.plan.doneWhen[i]?.text));
  const valid = action === "Retire" || (action === "Rename" ? questName.safeParse(name).success : !!reason.trim()
    && (action !== "Close" || !!notDone.trim() && criteria.every(item => !!evidence[item.id]?.trim())));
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
      {action === "Drop" && !!view.progress?.doneWhen.length && <ul>
        {view.progress.doneWhen.map(({ id, text, backing }) => <li key={id}>{text}: {backing?.kind === "verdict"
          ? `met, verified verdict ${backing.id}` : backing?.kind === "work" ? `met, work item ${backing.id} ${backing.state}` : "not met"}</li>)}
      </ul>}
      {action === "Close" && <>
        {criteria.map(item => <label key={item.id}>{item.text}
          <textarea rows={1} placeholder="Verified verdict or work item ID, or not met" value={evidence[item.id] ?? ""} required
            onChange={event => setEvidence({ ...evidence, [item.id]: event.target.value })} />
        </label>)}
        <label>Not done <textarea rows={1} placeholder="List unfinished work or write Nothing"
          value={notDone} onChange={event => setNotDone(event.target.value)} required /></label>
      </>}
    </>}
    {changed && <p role="alert">The quest changed. Cancel and review the latest standing.</p>}
    {problem && <p role="alert">{problem.message}</p>}
    <div className="tv-inline-actions">
      <button type="button" className="btn" disabled={pending} onClick={dismiss}>Cancel</button>
      <button type="submit" className="btn pri" disabled={unavailable || pending || changed || !valid}>
        {pending ? "Working…" : action === "Rename" ? "Save name" : action === "Replace Keeper" ? action : action === "Retire" ? "Retire outpost" : `${action} quest`}
      </button>
    </div>
  </form>;
}
