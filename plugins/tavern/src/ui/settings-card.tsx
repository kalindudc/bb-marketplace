import { experimental_useRpcMutation, experimental_useRpcQuery, type ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import type { z } from "zod";
import { settingsRpc, type pendingSettingsCard } from "../core/settings-rpc.ts";
import type { SettingChange } from "../core/settings.ts";

export const showSetting = (value: string | number | boolean) => JSON.stringify(value);

export function SettingChanges({ changes }: { changes: SettingChange[] }) {
  return <ul className="tv-setting-changes">{changes.map(({ key, before, after }) => <li key={key}>
    <code>{key}</code><span>From <code>{showSetting(before)}</code> to <code>{showSetting(after)}</code></span>
  </li>)}</ul>;
}

function SettingsAsk({ ask, unavailable, settled }: { ask: z.output<typeof pendingSettingsCard>; unavailable: boolean;
  settled: (message: string, error?: boolean) => void }) {
  const mutation = experimental_useRpcMutation({ contract: settingsRpc, method: "settings.answer" });
  const confirm = (action: "approve" | "decline") =>
    void mutation.mutate({ id: ask.id, version: ask.version, answer: { action } }).then(
      ({ applied }) => settled(applied ? "Settings change confirmed." : "Settings change declined."),
      (error: unknown) => settled(error instanceof Error ? error.message : String(error), true));
  return <section id={`ask-${ask.id}`} className="tv-setting-card tv-setting-ask" aria-label={ask.question}>
    <h3>{ask.question}</h3>
    <p className="m">Requested by <code>{ask.asker}</code> · {new Date(ask.createdAt).toLocaleString()}</p>
    <SettingChanges changes={ask.changes} />
    <div className="tv-setting-actions">
      <button type="button" className="btn pri" disabled={mutation.isPending || unavailable} onClick={() => confirm("approve")}>{ask.options[0].label}</button>
      <button type="button" className="btn" disabled={mutation.isPending || unavailable} onClick={() => confirm("decline")}>{ask.options[1].label}</button>
    </div>
  </section>;
}

export function SettingsAsks({ threadId }: { threadId?: string }) {
  const query = experimental_useRpcQuery({ contract: settingsRpc, method: "settings.pending", input: threadId ? { threadId } : {} });
  const [notice, setNotice] = useState<{ message: string; error: boolean }>();
  if (!query.data?.length && !notice && (!query.error || threadId)) return null;
  return <div className="tavern tv-settings-asks">
    {query.data?.map(ask => <SettingsAsk key={ask.id} ask={ask} unavailable={!!query.error}
      settled={(message, error = false) => setNotice({ message, error })} />)}
    {query.error && <p role="alert">Could not load pending settings changes. <button className="btn" onClick={() => void query.refetch()}>Retry</button></p>}
    {notice && <p role={notice.error ? "alert" : "status"}>{notice.message}</p>}
  </div>;
}

export function ThreadSettingsAsks({ threadId }: ExperimentalThreadHeaderRowProps) {
  return <SettingsAsks threadId={threadId} />;
}
