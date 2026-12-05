import { useId, useRef, useState } from "react";
import { memberNameList, sameSetting, type SettingRow } from "../core/settings.ts";

export function NameListField({ row, value, defaults, busy, stage }: {
  row: SettingRow; value: string[]; defaults: string[]; busy: boolean; stage: (names: string[]) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const chips = useRef<HTMLUListElement>(null);
  const storageKey = `tavern:settings:fold:${row.key}`;
  const [open, setOpen] = useState(() => {
    try { return sessionStorage.getItem(storageKey) === "open"; }
    catch { return false; }
  });
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  function add() {
    if (busy || !draft.trim()) return;
    const checked = memberNameList.safeParse([...value, ...draft.split(",")]);
    if (!checked.success) { setError(checked.error.issues[0].message); return; }
    stage(checked.data);
    setDraft("");
    setError("");
    input.current?.focus();
  }

  return <details className="tv-setting-row tv-setting-row-full tv-name-list" open={open} onToggle={event => {
    const next = event.currentTarget.open;
    setOpen(next);
    try {
      if (next) sessionStorage.setItem(storageKey, "open");
      else sessionStorage.removeItem(storageKey);
    } catch { /* The fold still works when storage is unavailable. */ }
  }}>
    <summary><span><strong>{row.label}</strong> <span className="m">· {value.length}</span></span></summary>
    {open && <div className="tv-setting-edit">
      <p className="m" id={`${id}-help`}>{row.help}</p>
      <code className="m">{row.key}</code>
      {value.length > 0 && <ul className="tv-setting-actions tv-name-chips" aria-label={row.label} ref={chips}>
        {value.map((name, i) => <li key={name}>
          <button type="button" className="btn tv-name-chip" aria-label={`Remove ${name}`} disabled={busy} onClick={() => {
            const next = chips.current?.children[i + 1] ?? chips.current?.children[i - 1];
            (next?.querySelector("button") ?? input.current)?.focus();
            setError("");
            stage(value.filter(item => item !== name));
          }}>{name} <span aria-hidden="true">×</span></button>
        </li>)}
      </ul>}
      {!value.length && <p role="alert">Keep at least one name in the list before saving.</p>}
      <label htmlFor={id}>Add {row.label.toLowerCase()}</label>
      <div className="tv-setting-actions">
        <input type="text" id={id} ref={input} value={draft} placeholder="Ash, Brook" aria-describedby={`${id}-help`}
          aria-invalid={!!error} disabled={busy} spellCheck={false} onChange={e => { setDraft(e.target.value); setError(""); }}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
        <button type="button" className="btn" disabled={busy || !draft.trim()} onClick={add}>Add names</button>
        <button type="button" className="btn ghost" disabled={busy || sameSetting(value, defaults)} onClick={() => {
          setDraft(""); setError(""); stage(defaults);
        }}>Restore defaults</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>}
  </details>;
}
