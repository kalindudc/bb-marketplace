import { newQuestId, type QuestId, type ThreadId } from "../core/ids.ts";
import type { Quest } from "../core/quest.ts";
import type { Database } from "./db.ts";
import { createSlot } from "./slots.ts";

type NewQuest = Omit<Quest, "questId" | "state" | "outpostId"> & {
  outpostId?: QuestId;
  keeper: { name: string; threadId: ThreadId };
};

export function createQuest(db: Database, { keeper, outpostId, ...definition }: NewQuest, at: number): Quest {
  return db.transaction(() => {
    if (outpostId !== undefined && readQuest(db, outpostId)?.kind !== "outpost") {
      throw new Error("The linked quest is not an outpost");
    }
    const quest: Quest = { ...definition, questId: newQuestId(), state: "open", outpostId: outpostId ?? null };
    db.prepare(`
      INSERT INTO quests (quest_id, kind, short_name, title, mandate, outpost_id, state)
      VALUES (@questId, @kind, @shortName, @title, @mandate, @outpostId, @state)
    `).run(quest);
    createSlot(db, { ...keeper, questId: quest.questId }, at);
    return quest;
  }).immediate();
}

const fields = "quest_id AS questId, kind, short_name AS shortName, title, mandate, outpost_id AS outpostId, state";

export function readQuest(db: Database, questId: QuestId): Quest | undefined {
  return db.prepare<[QuestId], Quest>(`SELECT ${fields} FROM quests WHERE quest_id = ?`).get(questId);
}

export function listQuests(db: Database): Quest[] {
  return db.prepare<[], Quest>(`SELECT ${fields} FROM quests ORDER BY rowid DESC`).all();
}
