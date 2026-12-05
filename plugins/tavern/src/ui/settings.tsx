import { experimental_copyToClipboard, experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useId, useRef, useState, type FormEvent } from "react";
import { filterSettings, sameSetting, settingList, SETTINGS_SECTIONS, type SettingsPreview, type SettingRow, type SettingValue } from "../core/settings.ts";
import { settingsRpc } from "../core/settings-rpc.ts";
import { SettingsAsks } from "./ask-card.tsx";
import "./settings.css";

const showSetting = (value: SettingValue) => JSON.stringify(value);

function SettingEditor({ row, onSaved }: { row: SettingRow; onSaved: (value: SettingValue) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<{ before: SettingValue; text: string }>();
  const mutation = experimental_useRpcMutation({ contract: settingsRpc, method: "settings.write" });
  const text = draft?.text ?? (Array.isArray(row.value) ? JSON.stringify(row.value, null, 2) : String(row.value));
  const edit = (next: string) => setDraft(previous => ({ before: previous?.before ?? row.value, text: next }));
  const save = async (value: SettingValue, before: SettingValue) => {
    await mutation.mutate({ key: row.key, value, before });
    setDraft(undefined);
    onSaved(value);
  };
  const [error, setError] = useState("");
  const attempt = (value: SettingValue, before: SettingValue) => {
    setError("");
    void save(value, before).catch(error => setError(error instanceof Error ? error.message : String(error)));
  };
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft || mutation.isPending) return;
    let value: SettingValue = text;
    if (typeof row.default === "number") {
      value = Number(text);
      if (!text.trim() || !Number.isFinite(value)) { setError("Enter a number."); return; }
    } else if (typeof row.default === "boolean") value = text === "true";
    else if (Array.isArray(row.default)) {
      try { value = settingList.parse(JSON.parse(text)); }
      catch { setError("Enter a JSON list of objects."); return; }
    }
    attempt(value, draft.before);
  }
  const control = { id, "aria-describedby": `${id}-help ${id}-default`, disabled: mutation.isPending };
  const atDefault = sameSetting(row.value, row.default);
  const resetDisabled = atDefault || mutation.isPending;
  return <form className="tv-setting-row" onSubmit={submit}>
    <div className="tv-setting-copy">
      <label htmlFor={id}>{row.label}</label>
      <p className="m" id={`${id}-help`}>{row.help}</p>
      <code className="m">{row.key}</code>
      <p className="m" id={`${id}-default`}>
        {atDefault ? "Default" : "Changed. Default:"}{atDefault ? "" : " "}
        {!atDefault && (row.default === "" ? <em>blank</em> : <code>{row.choices?.find(choice => choice.value === row.default)?.label ?? showSetting(row.default)}</code>)}
      </p>
    </div>
    <div className="tv-setting-edit">
      {row.choices ? <select {...control} value={text} onChange={e => edit(e.target.value)}>
        {row.choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
      </select> : row.multiline ? <textarea {...control} value={text} onChange={e => edit(e.target.value)} />
        : typeof row.default === "boolean" ? <input {...control} type="checkbox" checked={text === "true"} onChange={e => edit(String(e.target.checked))} />
        : <input {...control} type={typeof row.default === "number" ? "number" : "text"} step="any" value={text}
          onChange={e => edit(e.target.value)} autoComplete="off" spellCheck={false} />}
      <div className="tv-setting-actions">
        <button type="submit" className="btn" disabled={!draft || mutation.isPending}>Save<span className="sr"> {row.label}</span></button>
        <button type="button" className="btn ghost" aria-disabled={resetDisabled}
          onClick={() => { if (!resetDisabled) attempt(row.default, row.value); }}>Reset<span className="sr"> {row.label} to default</span></button>
        {draft && <button type="button" className="btn ghost" disabled={mutation.isPending}
          onClick={() => { setDraft(undefined); setError(""); document.getElementById(id)?.focus(); }}>Cancel<span className="sr"> {row.label} edit</span></button>}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  </form>;
}

function TomlControls() {
  const exportRpc = experimental_useRpcMutation({ contract: settingsRpc, method: "settings.export" });
  const previewRpc = experimental_useRpcMutation({ contract: settingsRpc, method: "settings.preview" });
  const importRpc = experimental_useRpcMutation({ contract: settingsRpc, method: "settings.import" });
  const [all, setAll] = useState(false);
  const [toml, setToml] = useState("");
  const [preview, setPreview] = useState<SettingsPreview>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const busy = exportRpc.isPending || previewRpc.isPending || importRpc.isPending;
  const uploadVersion = useRef(0);

  function run(work: () => Promise<void>) {
    setError("");
    setStatus("");
    void work().catch(error => setError(error instanceof Error ? error.message : String(error)));
  }

  function update(source: string) {
    setToml(source);
    setPreview(undefined);
    setStatus("");
    setError("");
  }

  async function exportFile(copy: boolean) {
    const source = await exportRpc.mutate({ all });
    if (copy) {
      if (!await experimental_copyToClipboard({ text: source })) throw new Error("Could not copy the TOML. Use Download TOML instead.");
      setStatus("Settings TOML copied.");
      return;
    }
    const url = URL.createObjectURL(new Blob([source], { type: "application/toml;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "tavern-settings.toml";
    link.click();
    // Let the browser consume the object URL first.
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setStatus("Settings TOML download started.");
  }

  const valid = !!preview?.changed.length && !preview.unknown.length && !preview.invalid.length;
  return <details className="tv-setting-card tv-setting-fold">
    <summary>TOML export and import</summary>
    <div className="tv-setting-fold-body">
      <h3>Export settings</h3>
      <p className="m">Download or copy your changes for your dotfiles.</p>
      <label className="tv-setting-check"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Include defaults and labels</label>
      <div className="tv-setting-actions">
        <button type="button" className="btn" onClick={() => run(() => exportFile(false))} disabled={busy}>Download TOML</button>
        <button type="button" className="btn" onClick={() => run(() => exportFile(true))} disabled={busy}>Copy TOML</button>
      </div>
      <h3>Import settings</h3>
      <p className="m">Review the changes before applying them. Settings not in the file stay as they are.</p>
      <label>Upload TOML <input type="file" accept=".toml,application/toml,text/plain" disabled={busy}
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          const version = ++uploadVersion.current;
          void file.text().then(source => { if (uploadVersion.current === version) update(source); },
            () => { if (uploadVersion.current === version) setError("Could not read the selected settings file."); });
        }} /></label>
      <label>Paste TOML<textarea className="tv-setting-toml" value={toml} disabled={busy} spellCheck={false}
        onChange={e => { uploadVersion.current++; update(e.target.value); }} /></label>
      <div className="tv-setting-actions">
        <button type="button" className="btn" disabled={busy || !toml.trim()} onClick={() => run(async () => {
          uploadVersion.current++;
          setPreview(await previewRpc.mutate({ toml }));
        })}>Preview import</button>
        <button type="button" className="btn pri" disabled={busy || !valid} onClick={() => run(async () => {
          if (!preview || !valid) return;
          const { changed } = await importRpc.mutate({ toml, expected: preview.changed });
          setPreview(undefined);
          setStatus(`Applied ${changed.length} ${changed.length === 1 ? "setting" : "settings"}.`);
        })}>Apply changes</button>
      </div>
      {preview && <div className="tv-setting-preview">
        <p role="status">{preview.changed.length} changed · {preview.unchanged.length} unchanged · {preview.unknown.length} unknown · {preview.invalid.length} invalid</p>
        <ul className="tv-setting-changes">{preview.changed.map(({ key, before, after }) => <li key={key}>
          <code>{key}</code><span>From <code>{showSetting(before)}</code> to <code>{showSetting(after)}</code></span>
        </li>)}</ul>
        {!!preview.unchanged.length && <p className="m">Unchanged: {preview.unchanged.join(", ")}</p>}
        {!!preview.unknown.length && <p>Unknown: {preview.unknown.join(", ")}</p>}
        {!!preview.invalid.length && <ul>{preview.invalid.map(({ key, message }) => <li key={key}>{key ? `${key}: ` : ""}{message}</li>)}</ul>}
      </div>}
      <p role="status">{status}</p>
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}

function HistoryRows() {
  const [pages, setPages] = useState<number[]>([]);
  const before = pages.at(-1);
  const query = experimental_useRpcQuery({ contract: settingsRpc, method: "settings.history", input: before === undefined ? {} : { before } });
  if (query.error) return <p role="alert">Could not load history. <button type="button" className="btn" onClick={() => void query.refetch()}>Retry</button></p>;
  if (!query.data) return <p role="status">Loading history…</p>;
  const { rows, next } = query.data;
  return <div className="tv-setting-fold-body">
    {!rows.length ? <p className="m">No settings changes recorded.</p> : <ol className="tv-setting-changes">
      {rows.map(row => <li key={row.id}>
        <strong>{row.key}</strong>
        <span>From <code>{showSetting(row.before)}</code> to <code>{showSetting(row.after)}</code></span>
        <p className="m">{row.migrated ? "Copied from BB settings" : row.threadId ? <>Agent <code>{row.threadId}</code></> : "You"}
          {row.confirmed && " · You confirmed"} · <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleString()}</time></p>
      </li>)}
    </ol>}
    {(pages.length > 0 || next !== null) && <div className="tv-setting-actions">
      <button type="button" className="btn" disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>Newer changes</button>
      <button type="button" className="btn" disabled={next === null} onClick={() => next !== null && setPages([...pages, next])}>Older changes</button>
    </div>}
  </div>;
}

export function TavernSettings() {
  const query = experimental_useRpcQuery({ contract: settingsRpc, method: "settings.list", input: {} });
  const [search, setSearch] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const [history, setHistory] = useState(false);
  const [notice, setNotice] = useState("");
  const searchBox = useRef<HTMLInputElement>(null);
  const id = useId();
  const rows = filterSettings(query.data ?? [], search, changedOnly);
  const clear = () => { setSearch(""); searchBox.current?.focus(); };
  return <div className="tavern tv-settings">
    <SettingsAsks />
    <p className="m">Find a setting, make a change, or take your settings with you.</p>
    <div className="tv-setting-tools" role="search" aria-label="Tavern settings">
      <label htmlFor={`${id}-search`}>Search settings</label>
      <div className="tv-setting-actions">
        <input type="search" id={`${id}-search`} ref={searchBox} value={search} placeholder="Label, help, key or section"
          onChange={e => setSearch(e.target.value)} onKeyDown={e => {
            if (e.key === "Escape" && search) { e.preventDefault(); e.stopPropagation(); clear(); }
          }} spellCheck={false} />
        {search && <button className="btn" type="button" onClick={clear}>Clear search</button>}
      </div>
      <label className="tv-setting-check"><input type="checkbox" checked={changedOnly}
        onChange={e => setChangedOnly(e.target.checked)} /> Changed from default</label>
      <p role="status" className="m">{!query.data ? query.error ? "" : "Loading settings…" : !rows.length
        ? "No settings match." : `${rows.length} ${rows.length === 1 ? "setting" : "settings"}`}</p>
      {notice && <p role="status">{notice}</p>}
      {query.error && <p role="alert">Could not refresh settings. <button className="btn" onClick={() => void query.refetch()}>Retry</button></p>}
    </div>
    <TomlControls />
    <details className="tv-setting-card tv-setting-fold" onToggle={event => setHistory(event.currentTarget.open)}>
      <summary>Settings history</summary>
      {history && <HistoryRows />}
    </details>
    {Object.entries(SETTINGS_SECTIONS).map(([section, title]) => {
      const group = rows.filter(row => row.section === section);
      return !!group.length && <section key={section} className="tv-setting-card" aria-labelledby={`${id}-${section}`}>
        <h3 id={`${id}-${section}`}>{title}</h3>
        {group.map(row => <SettingEditor key={row.key} row={row} onSaved={value => {
          setNotice(`${row.label} saved.`);
          if (changedOnly && sameSetting(value, row.default)) searchBox.current?.focus();
        }} />)}
      </section>;
    })}
  </div>;
}
