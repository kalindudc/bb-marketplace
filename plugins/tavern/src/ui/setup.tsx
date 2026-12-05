import type { ReactNode } from "react";
import { experimental_usePluginId, experimental_useRpcMutation, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { setupOffered, setupRpc, type SetupStatus } from "../core/setup-rpc.ts";
import "./settings.css";

export function TavernNotice({ label, warning, children }: { label: string; warning?: boolean; children: ReactNode }) {
  return <section className={`tavern tv-setting-card tv-setup-notice${warning ? " tv-notice-warn" : ""}`} aria-label={label}>{children}</section>;
}

export function SetupNoticeBody({ state, settings, importHref, onImport, start, dismiss, busy, error }: {
  state: SetupStatus["state"]; settings: boolean; importHref: string; onImport?: () => void;
  start: () => void; dismiss: () => void; busy?: boolean; error?: string;
}) {
  const offer = setupOffered(state);
  if (!offer && !settings) return null;
  return <TavernNotice label="Tavern setup">
    {offer && <div>
      <h3>Tavern is using its defaults</h3>
      <p className="m">Set up with an agent, about five minutes. You can keep using Tavern meanwhile.</p>
    </div>}
    <div className="tv-setting-actions">
      <button type="button" className={offer ? "btn pri" : "btn"} disabled={busy} onClick={start}>
        {offer ? "Set up with an agent" : "Set up again"}
      </button>
      {offer && <>
        {settings ? <button type="button" className="btn" onClick={onImport}>Import a settings file</button>
          : <a className="btn" href={importHref}>Import a settings file</a>}
        <button type="button" className="btn ghost" disabled={busy} onClick={dismiss}>Not now</button>
      </>}
    </div>
    {error && <p role="alert">{error}</p>}
  </TavernNotice>;
}

export function SetupNotice({ onImport }: { onImport?: () => void }) {
  const query = experimental_useRpcQuery({ contract: setupRpc, method: "setup.status", input: {} });
  const start = experimental_useRpcMutation({ contract: setupRpc, method: "setup.start" });
  const dismiss = experimental_useRpcMutation({ contract: setupRpc, method: "setup.notNow" });
  const navigate = useBbNavigate();
  const plugin = experimental_usePluginId();
  if (!query.data) return query.error && <p role="alert">Could not load setup. <button type="button" className="btn" onClick={query.refetch}>Retry</button></p>;
  return <SetupNoticeBody
    state={query.data.state}
    settings={!!onImport}
    onImport={onImport}
    importHref={`/settings/plugins/${encodeURIComponent(plugin)}#tavern-import`}
    busy={start.isPending || dismiss.isPending}
    error={(start.error ?? dismiss.error)?.message}
    start={() => void start.mutate({}).then(({ threadId }) => navigate.toThread(threadId), () => {})}
    dismiss={() => void dismiss.mutate({}).catch(() => {})}
  />;
}
