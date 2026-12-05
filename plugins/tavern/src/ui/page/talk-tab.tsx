import { ThreadChat, experimental_useRpcQuery, type ExperimentalTabRegistration, type JsonValue } from "@get-bb/plugin-sdk/app";
import type { QuestId } from "../../core/ids.ts";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { PANEL_PATH } from "./sidebar.tsx";

export const TALK_TAB = {
  id: "keeper-chat", context: { kind: "nav-panel", panelId: PANEL_PATH }, availability: "action",
} as const;

function Talk({ questId }: { questId: QuestId }) {
  const { data, error } = experimental_useRpcQuery({ contract: surfacesRpc, method: "quest.view", input: { questId } });
  if (error || !data) return <p className="tavern tv-surface-empty" role={error ? "alert" : "status"}>
    {error ? "Could not check which Keeper holds this quest. Open its thread from the quest page." : "Finding the current Keeper…"}
  </p>;
  const { keeper } = data.standing;
  return <ThreadChat key={keeper.threadId} threadId={keeper.threadId} variant="compact" focusRequest={1} />;
}

function TalkTab({ params }: { params: JsonValue | null }) {
  const quest = params && typeof params === "object" && !Array.isArray(params) ? params.questId : null;
  return typeof quest === "string" && /^qst_[a-zA-Z0-9_-]+$/.test(quest)
    ? <Talk questId={quest as QuestId} /> : <p className="tavern tv-surface-empty">Open this tab from a quest.</p>;
}

export const talkTab = { ...TALK_TAB, title: "Message Keeper", icon: "tavern/keeper", layout: "flush", component: TalkTab } satisfies ExperimentalTabRegistration;
