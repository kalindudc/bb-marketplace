import { experimental_copyToClipboard, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useRpcMutation } from "./rpc-input.ts";
import { useEffect, useId, useRef, useState, type Ref } from "react";
import { z } from "zod";
import { isSettingKey, sameSetting, settingChange, settingList, SETTINGS_CATALOG, SETTINGS_SECTIONS, VERIFY_COMMAND_APPROVALS, type SettingChange,
  type SettingsPreview, type SettingRow, type SettingSection, type SettingValue } from "../core/settings.ts";
import { settingsRpc } from "../core/settings-rpc.ts";
import { SettingsAsks, SettingsChangeDetails } from "./ask-card.tsx";
import { groupedSettings, ModelField, SettingField, usePiCatalog } from "./settings-fields.tsx";
import { useViewValue } from "./view-state.ts";
import { SetupNotice } from "./setup.tsx";
import { ResetHomeNotice } from "./page/home-notice.tsx";
import "./settings.css";

const showSetting = (value: SettingValue) => JSON.stringify(value);

const draftKey = "tavern:settings:draft";
const draftSchema = z.array(settingChange.refine(({ key }) => isSettingKey(key)));

function readDraft(): SettingChange[] {
  try {
    const saved = globalThis.sessionStorage?.getItem(draftKey);
    if (!saved) return [];
    const parsed = draftSchema.safeParse(JSON.parse(saved));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function parseDraftValue(change: SettingChange): SettingChange {
  if (!Array.isArray(change.before) || typeof change.after !== "string") return change;
  try {
    return { ...change, after: settingList.parse(JSON.parse(change.after)) };
  } catch {
    return change;
  }
}

const changed = ({ before, after }: SettingChange) => !sameSetting(before, after);

function TomlControls({ controls }: { controls: Ref<HTMLDetailsElement> }) {
  const [open, setOpen] = useViewValue<boolean>("toml", false);
  const exportRpc = useRpcMutation({ contract: settingsRpc, method: "settings.export" });
  const previewRpc = useRpcMutation({ contract: settingsRpc, method: "settings.preview" });
  const importRpc = useRpcMutation({ contract: settingsRpc, method: "settings.import" });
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
  return <details className="tv-setting-card tv-setting-fold" ref={controls} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>TOML export and import</summary>
    <div className="tv-setting-fold-body">
      <div className="tv-title-row">
        <h3>Export settings</h3>
        <div className="tv-title-actions">
          <button type="button" className="btn" onClick={() => run(() => exportFile(false))} disabled={busy}>Download TOML</button>
          <button type="button" className="btn" onClick={() => run(() => exportFile(true))} disabled={busy}>Copy TOML</button>
        </div>
      </div>
      <p className="m">Download or copy your changes for your dotfiles.</p>
      <label className="tv-setting-check"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Include defaults and labels</label>
      <h3 id="tavern-import" tabIndex={-1}>Import settings</h3>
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
        {row.additionalChanges?.length ? <>
          <strong>{1 + row.additionalChanges.length} settings changed</strong>
          <SettingsChangeDetails changes={[row, ...row.additionalChanges]} />
        </> : <>
          <strong>{row.key}</strong>
          <span>From <code>{showSetting(row.before)}</code> to <code>{showSetting(row.after)}</code></span>
        </>}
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

function openImport(controls: HTMLDetailsElement | null) {
  if (!controls) return;
  controls.open = true;
  const section = controls.querySelector<HTMLElement>("#tavern-import");
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: "nearest" });
}

export function TavernSettings({ section }: { section?: SettingSection } = {}) {
  const sectionRef = useRef<HTMLElement>(null);
  const importControls = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (globalThis.location?.hash === "#tavern-import") openImport(importControls.current);
  }, []);
  const query = experimental_useRpcQuery({ contract: settingsRpc, method: "settings.list", input: {} });
  const checkPins = useRpcMutation({ contract: settingsRpc, method: "settings.recheckPins" });
  const [pinStatus, setPinStatus] = useState<{ text: string; error?: boolean }>();
  const [search, setSearch] = useViewValue<string>("search", "", !!section);
  const [changedOnly, setChangedOnly] = useViewValue<boolean>("changed-only", false, !!section);
  const [history, setHistory] = useViewValue<boolean>("history", false);
  const loaded = !!query.data;
  useEffect(() => {
    if (!section || !loaded) return;
    sectionRef.current?.focus({ preventScroll: true });
    sectionRef.current?.scrollIntoView({ block: "start" });
  }, [section, loaded]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [storageIssue, setStorageIssue] = useState(false);
  const [draft, setDraft] = useState(readDraft);
  const [focusAsk, setFocusAsk] = useState<string>();
  const [revision, setRevision] = useState(0);
  const mutation = useRpcMutation({ contract: settingsRpc, method: "settings.writeDraft" });
  const searchBox = useRef<HTMLInputElement>(null);
  const id = useId();
  const rows = groupedSettings(query.data ?? [], search, changedOnly);
  const catalog = usePiCatalog(rows.some(row => row.reasoning));
  const byKey = new Map(draft.map(change => [change.key, change.after]));
  const changes = draft.map(parseDraftValue);
  const dirty = changes.filter(changed);
  const busy = mutation.isPending;
  const clear = () => { setSearch(""); searchBox.current?.focus(); };

  useEffect(() => {
    try {
      if (draft.length) sessionStorage.setItem(draftKey, JSON.stringify(draft));
      else sessionStorage.removeItem(draftKey);
      setStorageIssue(false);
    } catch {
      setStorageIssue(draft.length > 0);
    }
  }, [draft]);

  const hasChanges = dirty.length > 0;
  useEffect(() => {
    if (!hasChanges) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasChanges]);

  function stage(...edits: [SettingRow, SettingValue][]) {
    setError("");
    setNotice("");
    setDraft(previous => {
      const changes = new Map(previous.map(change => [change.key, change]));
      const edited = edits.map(([row, raw]) => {
        const after = typeof row.default === "number" && typeof raw === "string" && raw.trim() && Number.isFinite(Number(raw))
          ? Number(raw) : raw;
        return { key: row.key, before: changes.get(row.key)?.before ?? row.value, after };
      });
      const keep = edited.some(change => changed(parseDraftValue(change)));
      for (const change of edited) {
        if (keep) changes.set(change.key, change);
        else changes.delete(change.key);
      }
      return [...changes.values()];
    });
  }

  function discard() {
    setDraft([]);
    setError("");
    setRevision(version => version + 1);
  }

  async function save() {
    if (!hasChanges || mutation.isPending) return;
    const invalidList = changes.find(({ before, after }) => Array.isArray(before) && !Array.isArray(after));
    if (invalidList && isSettingKey(invalidList.key)) {
      setError(`${SETTINGS_CATALOG[invalidList.key].label}: Enter a JSON list of objects.`);
      return;
    }
    setError("");
    try {
      const { changed, confirmation } = await mutation.mutate({ changes });
      discard();
      if (confirmation) { setFocusAsk(confirmation); return; }
      setNotice(`${changed.length} ${changed.length === 1 ? "setting" : "settings"} saved.`);
      if (changedOnly) searchBox.current?.focus();
      void query.refetch();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }
  return <div className="tavern tv-settings">
    <SetupNotice onImport={() => openImport(importControls.current)} />
    <section className="tv-setting-card tv-setting-group" aria-labelledby={`${id}-command-approvals`}>
      <div className="tv-title-row">
        <h2 id={`${id}-command-approvals`}>Command approvals</h2>
        <div className="tv-title-actions">
          <button className="btn" type="button" disabled={checkPins.isPending} aria-describedby={`${id}-check-commands`} onClick={() => {
            setPinStatus(undefined);
            void checkPins.mutate({}).then(card => {
              if (card) setFocusAsk(card.id);
              else setPinStatus({ text: "No saved command files have changed since approval." });
            }, error => setPinStatus({ text: error instanceof Error ? error.message : String(error), error: true }));
          }}>{VERIFY_COMMAND_APPROVALS}</button>
        </div>
      </div>
      <p id={`${id}-check-commands`} className="m">If a saved command file has changed, Tavern asks you to review it. This check does not approve any change.</p>
      {pinStatus && <p role={pinStatus.error ? "alert" : "status"}>{pinStatus.text}</p>}
    </section>
    <ResetHomeNotice />
    <SettingsAsks focusAsk={focusAsk} />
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
    <TomlControls controls={importControls} />
    <details className="tv-setting-card tv-setting-fold" open={history} onToggle={event => setHistory(event.currentTarget.open)}>
      <summary>Settings history</summary>
      {history && <HistoryRows />}
    </details>
    {Object.entries(SETTINGS_SECTIONS).map(([key, title]) => {
      const group = rows.filter(row => row.section === key);
      return !!group.length && <section key={key} className="tv-setting-card" aria-labelledby={`${id}-${key}`}
        ref={key === section ? sectionRef : undefined} tabIndex={key === section ? -1 : undefined}>
        <h3 id={`${id}-${key}`}>{title}</h3>
        {group.map(row => {
          const value = byKey.get(row.key) ?? row.value;
          const reasoning = row.reasoning;
          return reasoning ? <ModelField key={`${row.key}-${revision}`} row={{ ...row, reasoning }} model={String(value)}
            reasoning={String(byKey.get(reasoning.key) ?? reasoning.value)} catalog={catalog} busy={busy}
            stage={(model, level) => stage([row, model], [reasoning, level])} />
            : <SettingField key={row.key} row={row} value={value} busy={busy} stage={value => stage([row, value])} />;
        })}
      </section>;
    })}
    {hasChanges && <div className="tv-setting-draft" aria-label="Settings draft">
      <span role="status">{dirty.length} unsaved {dirty.length === 1 ? "change" : "changes"}</span>
      <div className="tv-setting-actions">
        <button type="button" className="btn pri" disabled={busy || !query.data} onClick={() => save()}>Save changes</button>
        <button type="button" className="btn ghost" disabled={mutation.isPending} onClick={discard}>Discard</button>
      </div>
      {storageIssue && <p role="alert">This browser could not keep the draft. Save before leaving Settings.</p>}
      {error && <p role="alert">{error}</p>}
    </div>}
  </div>;
}
