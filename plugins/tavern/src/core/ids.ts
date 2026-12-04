import { randomUUID } from "node:crypto";

export type QuestId = `qst_${string}`;
export type ThreadId = string;

export function newQuestId(): QuestId {
  return `qst_${randomUUID()}`;
}
