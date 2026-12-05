import type { ExperimentalTabRegistration, ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import { OpenAsks } from "./quest-segment.tsx";
import { QUEST_TAB } from "./tabs.ts";

function QuestTab({ threadId }: ExperimentalThreadTabProps) {
  return <OpenAsks key={threadId} threadId={threadId} />;
}

export const questTab = { ...QUEST_TAB, title: "Quest", icon: "tavern/board-quest", component: QuestTab } satisfies ExperimentalTabRegistration;
