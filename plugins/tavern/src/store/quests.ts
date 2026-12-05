import { newQuestId, type QuestId, type ThreadId } from "../core/ids.ts";
import { deriveQuestName, questSlug } from "../core/quest-name.ts";
import type { Quest } from "../core/quest.ts";
import type { Database } from "./db.ts";
import { createSlot } from "./slots.ts";

type NewQuest = Omit<Quest, "questId" | "state" | "outpostId" | "name" | "shortName"> & {
  name?: string;
  shortName?: string;
  outpostId?: QuestId;
  projectId?: string | null;
  openingAskId?: string;
  keeper: { name: string; threadId: ThreadId };
};

export function createQuest(db: Database, { keeper, outpostId, projectId, openingAskId, ...definition }: NewQuest, at: number): Quest {
  return db.transaction(() => {
    if (outpostId !== undefined) {
      const outpost = readQuest(db, outpostId);
      if (definition.kind !== "quest" || outpost?.kind !== "outpost") throw new Error("The linked quest is not an outpost");
      if (outpost.state !== "open") throw new Error("The linked outpost is retired.");
    }
    const name = definition.name ?? deriveQuestName(definition.title);
    const shortName = definition.shortName ?? questSlug(name);
    const quest: Quest = { ...definition, name, shortName, questId: newQuestId(), state: "open", outpostId: outpostId ?? null };
    db.prepare(`
      INSERT INTO quests (quest_id, kind, name, short_name, title, mandate, outpost_id, state, project_id, opening_ask_id, display_number)
      VALUES (@questId, @kind, @name, @shortName, @title, @mandate, @outpostId, @state, @projectId, @openingAskId,
        (SELECT COALESCE(MAX(display_number), 0) + 1 FROM quests))
    `).run({ ...quest, projectId: projectId ?? null, openingAskId: openingAskId ?? null });
    createSlot(db, { ...keeper, questId: quest.questId }, at);
    return quest;
  }).immediate();
}

const fields = `quest_id AS questId, kind, name, short_name AS shortName, title,
  COALESCE(json_extract(outpost_charter, '$.instructions'), mandate) AS mandate, outpost_id AS outpostId,
  CASE WHEN retired_at IS NOT NULL THEN 'closed' ELSE state END AS state`;

function nameParts(db: Database, questId: QuestId) {
  return db.prepare<[QuestId], { name: string; number: number; shared: number }>(`
    SELECT q.name, q.display_number AS number, EXISTS (
      SELECT 1 FROM quests other WHERE other.name = q.name COLLATE NOCASE AND other.quest_id <> q.quest_id
    ) AS shared FROM quests q WHERE q.quest_id = ?
  `).get(questId);
}

export function displayName(db: Database, questId: QuestId): string | undefined {
  const row = nameParts(db, questId);
  return row && (row.shared ? `${row.name} · Quest ${row.number}` : row.name);
}

/** The quest's number when another quest shares its name: the part that tells them apart. */
export function questTwin(db: Database, questId: QuestId): number | undefined {
  const row = nameParts(db, questId);
  return row?.shared && row.number != null ? row.number : undefined;
}

export function readQuest(db: Database, questId: QuestId): Quest | undefined {
  return db.prepare<[QuestId], Quest>(`SELECT ${fields} FROM quests WHERE quest_id = ?`).get(questId);
}

export function readHome(db: Database): Quest | undefined {
  return db.prepare<[], Quest>(`SELECT ${fields} FROM quests WHERE kind = 'home'`).get();
}

export function questProject(db: Database, questId: QuestId): string | null | undefined {
  return db.prepare<[QuestId], string | null>("SELECT project_id FROM quests WHERE quest_id = ?").pluck().get(questId);
}

export function listQuests(db: Database): Quest[] {
  return db.prepare<[], Quest>(`SELECT ${fields} FROM quests ORDER BY rowid DESC`).all();
}
