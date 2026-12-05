import { experimental_ProviderModelPicker as ProviderModelPicker, useSdk,
  type ExperimentalProviderModelPickerValue } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState } from "react";
import { alwaysAskKinds, HELD_KINDS } from "../core/held-acts.ts";
import { JOBS, WORKER_JOBS } from "../core/jobs.ts";
import { filterSettings, sameSetting, type SettingRow, type SettingValue } from "../core/settings.ts";
import { NameListField } from "./name-list-field.tsx";

const pi = "pi";
const modelLabels = new Map([["keeper", "Keeper"], ...WORKER_JOBS.map(job => [job, JOBS[job].label] as const)]);
type FieldRow = SettingRow & { reasoning?: SettingRow };

export function groupedSettings(rows: SettingRow[], search: string, changedOnly: boolean): FieldRow[] {
  const byKey = new Map<string, SettingRow>(rows.map(row => [row.key, row]));
  const grouped: FieldRow[] = rows.flatMap(row => {
    const role = row.key.replace(/(?:Model|Reasoning)$/, "");
    const label = modelLabels.get(role);
    const reasoning = byKey.get(`${role}Reasoning`);
    if (!label || !reasoning || !byKey.has(`${role}Model`)) return [row];
    return row.key.endsWith("Reasoning") ? [] : [{ ...row, label: `${label} model and reasoning`, reasoning }];
  });
  return filterSettings(grouped, search, changedOnly);
}

type CatalogStatus = "loading" | "ready" | "unavailable";

export function usePiCatalog(visible: boolean) {
  const sdk = useSdk();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<CatalogStatus>("loading");
  useEffect(() => {
    if (!visible) return;
    const abort = new AbortController();
    setStatus("loading");
    void sdk.providers.models({ providerId: pi, signal: abort.signal }).then(result => {
      if (!abort.signal.aborted) setStatus(!result.modelLoadError && result.providers.some(provider => provider.id === pi) &&
        result.models.length > 0 ? "ready" : "unavailable");
    }, () => { if (!abort.signal.aborted) setStatus("unavailable"); });
    return () => abort.abort();
  }, [sdk, visible, attempt]);
  return { status, retry: () => setAttempt(attempt => attempt + 1) };
}

function FieldCopy({ row, id, labelId }: { row: FieldRow; id: string; labelId?: string }) {
  return <div className="tv-setting-copy">
    {labelId ? <strong id={labelId}>{row.label}</strong> : <label htmlFor={id}>{row.label}</label>}
    <p className="m" id={`${id}-help`}>{row.key === "alwaysAsk"
      ? "Choose which actions always need you. Production and shared-state writes always need your card."
      : row.reasoning ? "Choose the Pi model and reasoning for this role." : row.help}</p>
    <code className="m">{row.key}{row.reasoning && `, ${row.reasoning.key}`}</code>
  </div>;
}

const kindLabels = { send: "Sending as you", production: "Production and shared-state writes", merge: "Merging", credential: "Credentials" };

export function SettingField({ row, value, busy, stage }: {
  row: SettingRow; value: SettingValue; busy: boolean; stage: (value: SettingValue) => void;
}) {
  const id = useId();
  if (row.section === "names" && Array.isArray(row.default) && row.default.every(name => typeof name === "string") &&
      Array.isArray(value) && value.every(name => typeof name === "string")) {
    return <NameListField row={row} value={value} defaults={row.default} busy={busy} stage={stage} />;
  }
  const kinds = row.key === "alwaysAsk" ? alwaysAskKinds(String(value)) : undefined;
  const long = Array.isArray(row.default) || (typeof row.default === "string" && !row.choices && !kinds);
  const multiline = row.multiline || Array.isArray(row.default);
  const text = Array.isArray(value) ? JSON.stringify(value, null, 2) : String(value);
  const control = { id, "aria-describedby": `${id}-help`, disabled: busy };
  return <div className={`tv-setting-row${long ? " tv-setting-row-full" : ""}`}>
    <FieldCopy row={row} id={id} labelId={kinds && id} />
    <div className="tv-setting-edit">
      {kinds ? <fieldset aria-labelledby={id} aria-describedby={`${id}-help`} disabled={busy}>
        {HELD_KINDS.map(kind => <label key={kind} className="tv-setting-check">
          <input type="checkbox" checked={kinds.includes(kind)} onChange={e => stage(
            (e.target.checked ? [...kinds, kind] : kinds.filter(value => value !== kind)).join(", "))} /> {kindLabels[kind]}
        </label>)}
      </fieldset> : row.choices ? <select {...control} value={String(value)} onChange={e => stage(e.target.value)}>
        {row.choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
      </select> : long ? <textarea {...control} className="tv-setting-long" rows={1} value={text} spellCheck={false}
        onKeyDown={e => { if (!multiline && e.key === "Enter") e.preventDefault(); }}
        onChange={e => stage(multiline ? e.target.value : e.target.value.replace(/[\r\n]+/g, " "))} />
      : typeof row.default === "boolean" ? <input {...control} type="checkbox" checked={value === true} onChange={e => stage(e.target.checked)} />
      : <input {...control} type="number" step="any" value={String(value)} onChange={e => stage(e.target.value)} />}
      {!sameSetting(value, row.default) && <div className="tv-setting-actions">
        <button type="button" className="btn ghost" disabled={busy} onClick={() => stage(row.default)}>Reset<span className="sr"> {row.label}</span></button>
      </div>}
    </div>
  </div>;
}

export function ModelField({ row, model, reasoning, catalog, busy, stage }: {
  row: FieldRow & { reasoning: SettingRow }; model: string; reasoning: string;
  catalog: ReturnType<typeof usePiCatalog>; busy: boolean; stage: (model: string, reasoning: string) => void;
}) {
  const id = useId();
  const interacted = useRef(false);
  const isPiDefault = !model && !reasoning;
  const { status, retry } = catalog;
  const value: ExperimentalProviderModelPickerValue = { providerId: pi, model, reasoningLevel: reasoning };
  const reset = (model: string, reasoning: string) => { interacted.current = false; stage(model, reasoning); };
  return <div className="tv-setting-row">
    <FieldCopy row={row} id={id} labelId={id} />
    <div className="tv-setting-edit" role="group" aria-labelledby={id} aria-describedby={`${id}-help`}>
      {status !== "ready" ? <>
        <p className="m">{isPiDefault ? "Pi default" : <><code>{model || "Pi default model"}</code> · {reasoning || "Pi default reasoning"}</>}</p>
        {status === "loading" ? <p role="status">Loading Pi models…</p> : <div className="tv-setting-actions">
          <p role="status">Pi models unavailable.</p>
          <button type="button" className="btn" onClick={retry}>Retry<span className="sr"> Pi models</span></button>
        </div>}
      </> : <>
        {(!model || !reasoning) && <p className="m">{isPiDefault ? "Pi default" : !model ? "Pi default model" : "Pi default reasoning"}</p>}
        <div className="tv-setting-picker" onClickCapture={() => { interacted.current = true; }}
          onKeyDownCapture={event => {
            if (["Enter", " ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) interacted.current = true;
          }}>
          <ProviderModelPicker value={value} onChange={next => {
            // The host also emits while reconciling its catalog on mount.
            if (interacted.current && !busy && next.providerId === pi && next.model) stage(next.model, next.reasoningLevel);
          }} allowProviderChange={false} align="end" disabled={busy} />
        </div>
        <div className="tv-setting-actions">
          {!isPiDefault && <button type="button" className="btn ghost" disabled={busy}
            onClick={() => reset("", "")}>Use Pi default</button>}
          {(row.default !== "" || row.reasoning.default !== "") && (row.default !== model || row.reasoning.default !== reasoning) &&
            <button type="button" className="btn ghost" disabled={busy}
              onClick={() => reset(String(row.default), String(row.reasoning.default))}>Reset to Tavern default</button>}
        </div>
      </>}
    </div>
  </div>;
}
