import { randomUUID } from "node:crypto";
import { experimental_PluginRpcRefusal, type BbPluginApi, type MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { closed, journalOrder } from "../core/journal.ts";
import { isReplacementPrompt } from "../core/ledger.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { Database } from "../store/db.ts";
import type { JournalStore } from "../store/journal.ts";
import { questProject, readQuest } from "../store/quests.ts";
import { readFirstLedgerMessage } from "../store/ledger.ts";
import { keeperTask, memberTitle, rememberMemberTitle } from "./member-titles.ts";
import { listKeeperHandoffs, readKeeperHandoff, readSlot, replaceKeeper, reserveKeeperName } from "../store/slots.ts";
import { configuredNamePool } from "../store/member-names.ts";
import { readSpendHold } from "../store/spend.ts";
import { SWEEP_MS } from "./outbox.ts";
import type { Settings } from "../core/settings.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { retiredThread } from "./quests.ts";

export function createKeeperReplacement(
  bb: BbPluginApi, db: Database, identity: PluginIdentity, journal: JournalStore,
  settings: () => Promise<Readonly<Settings>>, now = Date.now,
) {
  const starting = new Map<QuestId, string>();
  const prepared = db.prepare("UPDATE keeper_handoffs SET prepared = 1 WHERE thread_id = ?");
  const finish = db.prepare("DELETE FROM keeper_handoffs WHERE thread_id = ? AND prepared = 1");
  bb.events.on("thread.active", ({ thread }) => { finish.run(thread.id); });

  function requireSpendAvailable(questId: QuestId) {
    if (readSpendHold(db, questId)) throw new experimental_PluginRpcRefusal({
      code: "conflict", message: "This quest is on a spend hold. Wait for the user to lift it or replace the Keeper directly from the Tavern client.",
    });
  }

  async function replace(questId: QuestId, rawReason: string,
    { expectedRevision, requestedBy, fromClient, projectId: newProject }: {
      expectedRevision?: number; requestedBy?: ThreadId; fromClient?: boolean; projectId?: string;
    } = {}) {
    const reason = rawReason.trim();
    if (!reason) throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Give a reason for replacing the Keeper." });
    const slot = readSlot(db, questId);
    if (!slot) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Quest not found." });
    if (expectedRevision !== undefined && expectedRevision !== slot.revision) {
      throw new experimental_PluginRpcRefusal({ code: "conflict", message: "This Keeper has already been replaced." });
    }
    const requireOpen = () => {
      const quest = readQuest(db, questId);
      if (!quest) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Quest not found." });
      if (quest.state === "closed") {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: "Reopen the quest first" });
      }
      return quest;
    };
    requireOpen();
    if (!fromClient) requireSpendAvailable(questId);
    if (starting.has(questId) || readKeeperHandoff(db, slot.threadId)) {
      throw new experimental_PluginRpcRefusal({ code: "conflict", message: "This quest already has a Keeper handoff in progress." });
    }
    const token = randomUUID();
    starting.set(questId, token);
    let reserved: ReturnType<typeof reserveKeeperName> | undefined;
    try {
      const old = await bb.sdk.threads.get({ threadId: slot.threadId }).catch((error: unknown) => {
        if (!retiredThread(error)) throw error;
        return undefined;
      });
      const projectId = newProject ?? old?.projectId ?? questProject(db, questId);
      if (!projectId) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: "The old Keeper has no recorded project or environment." });
      }
      const options = await settings();
      const { keeperModel, keeperReasoning } = options;
      const quest = requireOpen();
      if (!fromClient) requireSpendAvailable(questId);
      const openJournal = journalOrder(journal.read(slot.threadId)).filter((entry) => !closed(entry))
        .map(({ id, status, text }) => `[${id}] ${status}: ${text}`).join("\n");
      const picked = reserved = reserveKeeperName(db, configuredNamePool(db, options, quest.kind === "home" ? "homeKeeperNames" : "keeperNames"), slot);
      const title = memberTitle(picked.name, keeperTask(quest));
      const thread = await bb.sdk.threads.spawn({
        projectId, environment: old?.projectId === projectId && old.environmentId ? { type: "reuse", environmentId: old.environmentId } : { type: "project-default" }, providerId: "pi",
        title, prompt: readFirstLedgerMessage(db, questId, {
          name: reserved.name, previousName: slot.name, openJournal,
        }, options),
        pluginSubmission: { pluginId: identity.pluginId, data: token },
        ...(keeperModel.trim() ? { model: keeperModel.trim() } : {}),
        ...(keeperReasoning.trim() ? { reasoningLevel: keeperReasoning.trim() } : {}),
      });
      try {
        requireOpen();
        if (requestedBy && resolveThreadIdentity(db, requestedBy)?.state !== "current") {
          throw new Error("The home Keeper changed during the handoff.");
        }
        return db.transaction(() => {
          const { slot: next } = replaceKeeper(db, questId, slot.revision, thread.id, reason, now(), { name: picked.name, projectId: newProject });
          rememberMemberTitle(db, thread.id, title);
          return next;
        }).immediate();
      } catch (error) {
        try { await bb.sdk.threads.stop({ threadId: thread.id }); }
        catch (stopError) { bb.log.warn(`Tavern could not stop unbound Keeper ${thread.id}: ${String(stopError)}`); }
        throw error;
      }
    } finally {
      reserved?.release();
      starting.delete(questId);
    }
  }

  function wait({ thread, input, experimental_submission: submission }: MessageDispatchHookContext) {
    if (thread.originPluginId !== identity.pluginId) return;
    const startingReplacement = submission?.pluginId === identity.pluginId &&
      [...starting.values()].some((token) => token === submission.data);
    const handoff = readKeeperHandoff(db, thread.id);
    if (startingReplacement || (handoff && (!handoff.prepared || !isReplacementPrompt(input.text, handoff.questId)))) {
      return { action: "wait" as const, reason: "Tavern is moving the quest to its new Keeper.", sendAt: now() + SWEEP_MS };
    }
  }

  async function sweep(signal: AbortSignal) {
    for (const handoff of listKeeperHandoffs(db)) {
      if (signal.aborted) return;
      try {
        if (handoff.prepared) {
          try {
            const holder = await bb.sdk.threads.get({ threadId: handoff.threadId, signal });
            if (holder.status !== "pending" || holder.archivedAt !== null || holder.deletedAt !== null) finish.run(handoff.threadId);
          } catch (error) {
            if (!retiredThread(error)) throw error;
            finish.run(handoff.threadId);
          }
          continue;
        }
        try {
          const threadId = handoff.previousThreadId;
          await bb.sdk.threads.stop({ threadId, signal });
          if (readQuest(db, handoff.questId)?.kind === "home") {
            const previous = await bb.sdk.threads.get({ threadId, signal });
            if (previous.archivedAt === null && previous.deletedAt === null) await bb.sdk.threads.archive({ threadId, signal });
          }
        } catch (error) { if (!retiredThread(error)) throw error; }
        const workers = db.prepare<[QuestId], string>(
          "SELECT thread_id FROM workers WHERE quest_id = ? AND state <> 'released' ORDER BY rowid",
        ).pluck().all(handoff.questId);
        for (const threadId of workers) {
          if (signal.aborted) return;
          try {
            const worker = await bb.sdk.threads.get({ threadId, signal });
            if (worker.archivedAt !== null || worker.deletedAt !== null || worker.parentThreadId === handoff.threadId) continue;
            if (!db.prepare("SELECT 1 FROM workers WHERE thread_id = ? AND state <> 'released'").get(threadId)) continue;
            await bb.sdk.threads.update({ threadId, parentThreadId: handoff.threadId });
          } catch (error) { if (!retiredThread(error)) throw error; }
        }
        if (signal.aborted) return;
        prepared.run(handoff.threadId);
      } catch (error) {
        bb.log.warn(`Tavern could not finish the Keeper handoff for ${handoff.questId}: ${String(error)}`);
      }
    }
  }

  return { replace, requireSpendAvailable, wait, sweep };
}

export type KeeperReplacement = ReturnType<typeof createKeeperReplacement>;
