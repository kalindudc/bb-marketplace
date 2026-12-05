import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId } from "../core/ids.ts";
import { plainWords } from "../core/plain-words.ts";
import type { Quest } from "../core/quest.ts";
import type { KeeperSlot } from "../core/slot.ts";
import type { Database } from "../store/db.ts";
import { listQuests, readQuest } from "../store/quests.ts";
import { readSlot } from "../store/slots.ts";

export function memberTitle(name: string, task: string) {
  const brief = plainWords(task.trim().split(/\r?\n/u, 1)[0])
    .replace(/^(?:ranger|scout|smith|builder|warden|checker|wanderer|keeper):\s*/iu, "")
    .replace(/\s+/gu, " ").trim();
  return `${name.replace(/\s+/gu, " ").trim()} · ${brief || "Untitled task"}`;
}

export const keeperTask = (quest: Pick<Quest, "kind" | "name">) => quest.kind === "home" ? "Tavern home" : quest.name;

export function rememberMemberTitle(db: Database, threadId: string, title: string | null) {
  db.prepare(`INSERT INTO member_thread_titles (thread_id, title) VALUES (?, ?)
    ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title`).run(threadId, title);
}

export function createMemberTitles(bb: BbPluginApi, db: Database, pluginId: string) {
  const previous = db.prepare<[string], { title: string | null }>("SELECT title FROM member_thread_titles WHERE thread_id = ?");
  const workers = db.prepare<[QuestId], { threadId: string; name: string; brief: string }>(`
    SELECT w.thread_id AS threadId, w.name, a.brief FROM workers w JOIN worker_activity a USING (thread_id)
    WHERE w.quest_id = ? AND w.state <> 'released'
  `);
  const firstName = db.prepare<[QuestId], string>(`
    SELECT json_extract(detail, '$.from') FROM history WHERE quest_id = ? AND kind = 'quest-renamed' ORDER BY id LIMIT 1
  `).pluck();
  const updates = new Map<QuestId, Promise<void>>();

  async function update(threadId: string, title: string, legacyTitle: string, signal?: AbortSignal) {
    const saved = previous.get(threadId);
    if (!bb.sdk.threads.update || saved?.title === null || saved?.title === title || signal?.aborted) return;
    try {
      const thread = await bb.sdk.threads.get({ threadId, signal });
      if (signal?.aborted || thread.archivedAt !== null || thread.deletedAt !== null) return;
      if (!saved && thread.originPluginId !== pluginId) return;
      if (thread.title !== (saved ? saved.title : legacyTitle)) {
        rememberMemberTitle(db, threadId, null);
        return;
      }
      await bb.sdk.threads.update({ threadId, title });
      if (!signal?.aborted) rememberMemberTitle(db, threadId, title);
    } catch (error) {
      if (!signal?.aborted && !(error instanceof Error && "status" in error && (error.status === 404 || error.status === 410)))
        bb.log.warn(`Could not update a Tavern member’s thread title (${error instanceof Error ? error.name : "error"}).`);
    }
  }

  const legacyKeeperTitle = (quest: Quest, slot: KeeperSlot) => slot.revision > 1 ? quest.title
    : quest.kind === "home" ? "Tavern home Keeper" : firstName.get(quest.questId) ?? quest.name;

  async function syncKeeper(questId: QuestId, signal?: AbortSignal) {
    const syncing = (updates.get(questId) ?? Promise.resolve()).then(async () => {
      if (signal?.aborted) return;
      const quest = readQuest(db, questId);
      const slot = readSlot(db, questId);
      if (!quest || quest.state !== "open" || !slot) return;
      await update(slot.threadId, memberTitle(slot.name, keeperTask(quest)), legacyKeeperTitle(quest, slot), signal);
    });
    updates.set(questId, syncing);
    try { await syncing; }
    finally { if (updates.get(questId) === syncing) updates.delete(questId); }
  }

  async function backfill(signal: AbortSignal) {
    for (const { questId, state } of listQuests(db)) {
      if (signal.aborted) return;
      if (state !== "open") continue;
      await syncKeeper(questId, signal);
      for (const { threadId, name, brief } of workers.all(questId)) {
        if (!previous.get(threadId)) await update(threadId, memberTitle(name, brief), name, signal);
      }
    }
  }

  return { backfill, syncKeeper };
}
