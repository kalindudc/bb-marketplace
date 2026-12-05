import { ThreadChat, experimental_useRpcQuery, useComposers, type ExperimentalTabRegistration, type experimental_useAppPanel, type JsonValue } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef } from "react";
import type { QuestId } from "../../core/ids.ts";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { PANEL_PATH } from "./sidebar.tsx";

export const TALK_TAB = {
  id: "keeper-chat", context: { kind: "nav-panel", panelId: PANEL_PATH }, availability: "action",
} as const;

function tabParams(params: JsonValue | null) {
  return params && typeof params === "object" && !Array.isArray(params) ? params : null;
}

export function closeTalkTabs(panel: ReturnType<typeof experimental_useAppPanel>, pluginId: string, keepQuest?: QuestId,
  tabs = panel.getTabs().tabs) {
  for (const { key, detail } of tabs) {
    if (detail.kind === "plugin" && detail.pluginId === pluginId && detail.tab.id === TALK_TAB.id &&
        (!keepQuest || tabParams(detail.params)?.questId !== keepQuest)) panel.closeTab(key);
  }
}

function SeedDraft({ threadId, draft }: { threadId: string; draft: string }) {
  const composer = useComposers().find(({ scope }) => scope.kind === "thread" && scope.threadId === threadId);
  const applied = useRef<string>(undefined);
  useEffect(() => {
    if (!composer || applied.current === draft) return;
    applied.current = draft;
    if (!composer.text.includes(draft.trim())) composer.insert(draft, { at: "end", block: true });
  }, [composer, draft]);
  return null;
}

function Talk({ questId, draft }: { questId: QuestId; draft?: string }) {
  const { data, error } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.view", input: { questId } });
  if (error || !data) return <p className="tavern tv-surface-empty" role={error ? "alert" : "status"}>
    {error ? "Could not check which Keeper holds this quest. Open its thread from the quest page." : "Finding the current Keeper…"}
  </p>;
  const { keeper } = data.standing;
  return <>
    <ThreadChat key={keeper.threadId} threadId={keeper.threadId} variant="compact" focusRequest={1} />
    {draft && <SeedDraft key={keeper.threadId} threadId={keeper.threadId} draft={draft} />}
  </>;
}

function TalkTab({ params }: { params: JsonValue | null }) {
  const record = tabParams(params);
  const quest = record?.questId;
  const draft = typeof record?.draft === "string" ? record.draft : undefined;
  const former = record?.former;
  if (typeof former === "string" && /^thr_[a-zA-Z0-9_-]+$/.test(former))
    return <ThreadChat key={former} threadId={former} variant="timeline" />;
  return typeof quest === "string" && /^qst_[a-zA-Z0-9_-]+$/.test(quest)
    ? <Talk questId={quest as QuestId} draft={draft} /> : <p className="tavern tv-surface-empty">Open this tab from a quest.</p>;
}

export const talkTab = { ...TALK_TAB, title: "Message Keeper", icon: "tavern/keeper", layout: "flush", component: TalkTab } satisfies ExperimentalTabRegistration;
