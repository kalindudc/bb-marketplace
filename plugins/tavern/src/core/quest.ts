import type { QuestId } from "./ids.ts";

export const QUEST_KINDS = ["home", "quest", "outpost"] as const;
export type QuestKind = typeof QUEST_KINDS[number];
export type QuestState = "open" | "closed";

export interface Quest {
  questId: QuestId;
  kind: QuestKind;
  name: string;
  shortName: string;
  title: string;
  mandate: string;
  outpostId: QuestId | null;
  state: QuestState;
}

export function transitionQuest(
  kind: QuestKind,
  state: QuestState,
  event: "close" | "reopen",
): QuestState {
  if (kind !== "quest") {
    if (event === "close") throw new Error(`Cannot close a standing ${kind}`);
    return state;
  }
  return event === "close" ? "closed" : "open";
}
