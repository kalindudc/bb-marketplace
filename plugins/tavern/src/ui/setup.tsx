import type { ReactNode } from "react";
import { experimental_usePluginId, experimental_useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useRpcMutation } from "./rpc-input.ts";
import { SetupHoldCard } from "./ask-card.tsx";
import { Decision, openDecisions, useThreadDecisions } from "./thread/provenance.tsx";
import { useViewValue } from "./view-state.ts";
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
    <div className="tv-title-row">
      <h3>{state === "in-progress" ? "Setup has started" : offer ? "Tavern is using its defaults" : "Tavern setup"}</h3>
      <div className="tv-title-actions">
        <button type="button" className={offer ? "btn pri" : "btn"} disabled={busy} onClick={start}>
          {state === "in-progress" ? "Open setup thread" : offer ? "Set up with an agent" : "Set up again"}
        </button>
        {offer && <>
          {settings ? <button type="button" className="btn" onClick={onImport}>Import a settings file</button>
            : <a className="btn" href={importHref}>Import a settings file</a>}
          <button type="button" className="btn ghost" disabled={busy} onClick={dismiss}>Not now</button>
        </>}
      </div>
    </div>
    {offer && <p className="m">Set up with an agent, about five minutes. You can keep using Tavern meanwhile.</p>}
    {error && <p role="alert">{error}</p>}
  </TavernNotice>;
}

type Progress = NonNullable<SetupStatus["progress"]>;
const stages: Record<Progress["stage"], { title: string; help: string }> = {
  reading: { title: "Reading your settings", help: "There is nothing you need to do yet." },
  asking: { title: "Waiting for your answers", help: "Answer here or open the setup thread for more context." },
  preview: { title: "Waiting for your approval", help: "Review the changes. Nothing applies until you choose Apply changes." },
  applied: { title: "Settings applied", help: "The agent is checking the saved settings." },
  done: { title: "Setup complete", help: "" },
};

export function SetupProgressBody({ progress, open, dismiss, children }: {
  progress: Progress; open: () => void; dismiss: () => void; children?: ReactNode;
}) {
  const { stage, checks, changed, outcome } = progress;
  const { title, help } = stages[stage];
  return <TavernNotice label="Tavern setup">
    <div aria-live="polite" className="tv-setup-copy">
      <p className="m">Tavern setup</p>
      <div className="tv-title-row">
        <h3>{title}</h3>
        <div className="tv-title-actions">
          <button type="button" className="btn" onClick={open}>Open setup thread</button>
          {stage === "done" && <button type="button" className="btn ghost" onClick={dismiss}>Dismiss</button>}
        </div>
      </div>
      {help && <p>{help}</p>}
      {stage === "reading" && outcome && <p>{outcome === "declined"
        ? "You declined the preview. Nothing from that card was applied."
        : "Settings changed while the preview was open. Nothing from that card was applied."}</p>}
      {stage === "done" && <p>{changed.length ? `Changed: ${changed.join(", ")}.` : "Nothing to change."}</p>}
      {checks && <dl className="tv-setup-checks">
        <dt>Settings</dt><dd>{checks.settings}</dd>
        <dt>Forges</dt><dd>{checks.forges}</dd>
        <dt>Placement</dt><dd>{checks.placement}</dd>
      </dl>}
    </div>
    {children}
  </TavernNotice>;
}

function SetupProgress({ threadId, progress }: { threadId: string; progress: Progress }) {
  const navigate = useBbNavigate();
  const [dismissed, setDismissed] = useViewValue<boolean>(`setup-result:${threadId}`, false);
  const decisions = useThreadDecisions(threadId, progress.stage !== "done");
  if (progress.stage === "done" && dismissed) return null;
  const open = openDecisions(decisions.data);
  const { stage } = progress;
  return <SetupProgressBody progress={progress} open={() => navigate.toThread(threadId)} dismiss={() => setDismissed(true)}>
    {stage !== "done" && <>
      {open.map(decision => <Decision key={decision.item.id} decision={decision} unavailable={!!decisions.error} panel />)}
      {stage === "asking" && <SetupHoldCard threadId={threadId} />}
    </>}
  </SetupProgressBody>;
}

export function SetupNotice({ onImport }: { onImport?: () => void }) {
  const query = experimental_useRpcQuery({ contract: setupRpc, method: "setup.status", input: {} });
  const start = useRpcMutation({ contract: setupRpc, method: "setup.start" });
  const dismiss = useRpcMutation({ contract: setupRpc, method: "setup.notNow" });
  const navigate = useBbNavigate();
  const plugin = experimental_usePluginId();
  if (!query.data) return query.error && <p role="alert">Could not load setup. <button type="button" className="btn" onClick={query.refetch}>Retry</button></p>;
  const { threadId, progress, state } = query.data;
  if (!onImport && state !== "not-now" && threadId && progress && (state !== "done" || progress.checks)) {
    return <SetupProgress key={threadId} threadId={threadId} progress={progress} />;
  }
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
