import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { ThreadId } from "../core/ids.ts";
import { journalOrder } from "../core/journal.ts";
import { compareAsks } from "../core/needs.ts";
import { questRowTag, threadRpc, type ThreadContext, type ThreadDecision } from "../core/thread-rpc.ts";
import type { Database } from "../store/db.ts";
import type { JournalStore } from "../store/journal.ts";
import { listQuests, readHome, readQuest } from "../store/quests.ts";
import { takeoverWords } from "./quest-record.ts";
import { listKeeperHandoffs, readKeeperTakeover, readSlot } from "../store/slots.ts";
import { workerBrief } from "../store/workers.ts";
import { ownWorkerRecord } from "../store/work-chain.ts";
import { latestStatus } from "../store/status.ts";
import type { Asks } from "./asks.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { readReceipts, resolveActReceipts, resolveDeliveryReceipts } from "./receipts.ts";
import { retiredThread, type QuestService } from "./quests.ts";
import { pendingSettings } from "./settings/rpc.ts";
import { isSetupThread } from "../store/setup.ts";
import type { SettingsStore } from "./settings/store.ts";
import type { Spend } from "./spend.ts";

export function selectDecisionAnchor<T extends { id: string; turnId: string | null; role: "user" | "assistant"; createdAt: number }>(
  rows: readonly T[], turnId: string, at: number,
) {
  return rows.filter(row => row.turnId === turnId && row.createdAt <= at)
    .sort((a, b) => b.createdAt - a.createdAt)[0]?.id ?? null;
}

export async function anchors(bb: BbPluginApi, threadId: string, times: readonly number[]) {
  const result = new Map<number, string>();
  if (!times.length) return result;
  const targets = [...new Set(times)].sort((a, b) => b - a);
  try {
    const turns = new Map<number, string>();
    let beforeSeq: string | undefined;
    let next = 0;
    while (next < targets.length) {
      const events = await bb.sdk.threads.events.list({ threadId, beforeSeq, order: "desc", types: ["turn/started", "turn/completed"] });
      for (const boundary of events) {
        while (next < targets.length && boundary.createdAt <= targets[next]) {
          const at = targets[next++];
          if (boundary.type === "turn/started" && boundary.scope.kind === "turn") turns.set(at, boundary.scope.turnId);
        }
      }
      const last = events.at(-1);
      if (!last) break;
      beforeSeq = String(last.seq);
    }
    if (!turns.size) return result;
    type Cursor = { anchorSeq: number; anchorId: string };
    const timeline = (cursor: Cursor | null) => bb.sdk.threads.timeline({ threadId, includeNestedRows: "false",
      ...(cursor ? { beforeAnchorSeq: String(cursor.anchorSeq), beforeAnchorId: cursor.anchorId } : {}),
    });
    let cursor: Cursor | null = null;
    const oldest = targets.at(-1)!;
    do {
      const page = await timeline(cursor);
      const messages = page.rows.flatMap(row => row.kind === "conversation" ? [row] : []);
      for (const [at, turnId] of turns) {
        const id = selectDecisionAnchor(messages, turnId, at);
        if (id) { result.set(at, id); turns.delete(at); }
      }
      cursor = page.timelinePage.olderCursor;
      if (messages.some(row => row.createdAt < oldest && ![...turns.values()].includes(row.turnId ?? ""))) break;
    } while (turns.size && cursor);
  } catch (error) {
    if (!retiredThread(error)) bb.log.warn(`Tavern could not locate an inline decision in ${threadId}.`);
  }
  return result;
}

export function registerThreadRpc(bb: BbPluginApi, db: Database, quests: QuestService, asks: Asks,
  settings: SettingsStore, journal: JournalStore, spend: Spend,
) {
  const heldByThread = db.prepare<[ThreadId], { id: string; heldId: string; callAt: number | null; messageId: string | null; issuer: string | null }>(`
    SELECT a.id, h.id AS heldId, CASE WHEN h.actor_thread_id = a.asker_thread_id THEN h.call_at END AS callAt,
      CASE WHEN h.actor_thread_id = a.asker_thread_id THEN h.call_message_id END AS messageId,
      (SELECT json_extract(detail, '$.threadId') FROM history WHERE kind = 'held-act-escalated'
       AND quest_id = a.quest_id AND json_extract(detail, '$.id') = h.id ORDER BY id DESC LIMIT 1) AS issuer
    FROM asks a JOIN held_acts h ON h.id = a.held_act_id WHERE a.asker_thread_id = ? ORDER BY a.created_at
  `);
  const settingAnchor = db.prepare<[string], string | null>("SELECT message_id FROM settings_pending WHERE id = ?").pluck();
  const saveSettingAnchor = db.prepare("UPDATE settings_pending SET message_id = ? WHERE id = ? AND message_id IS NULL");
  const saveHoldAnchor = db.prepare("UPDATE held_acts SET call_message_id = ? WHERE id = ? AND call_message_id IS NULL");
  const check = (kind: string) => {
    if (kind !== "client") throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Use the Tavern client to view this thread." });
  };
  const rowHidden = async (threadId: string) => await bb.storage.kv.get(questRowTag(threadId)) === true;
  bb.rpc.register(threadRpc, {
    async "thread.quest"({ threadId }, { experimental_caller }) {
      check(experimental_caller.kind);
      const owner = resolveThreadIdentity(db, threadId);
      if (!owner || owner.job === "descendant") return null;
      const { questId, questKind } = owner;
      const [standing] = await quests.standing(questId);
      const { quest, keeper, state, paused, keeperFailed, openAsks, keeperActive } = standing;
      const holder = resolveThreadIdentity(db, threadId);
      const former = holder?.job === "keeper" && holder.state === "fenced";
      const home = readHome(db);
      const failure = owner.job === "keeper" && !former && keeperFailed ? {
        replacing: listKeeperHandoffs(db).some(handoff => handoff.previousThreadId === threadId),
        home: home && home.questId !== questId ? readSlot(db, home.questId) ?? null : null,
      } : null;
      const steps = journalOrder(journal.read(keeper.threadId));
      const owned = steps.map((step, index) => ({ ...step, index: index + 1 })).filter(step => step.owner === threadId);
      const workerStep = (owned.find(step => step.status === "doing") ?? owned[0])?.index ?? null;
      const takeover = holder?.job === "keeper" ? readKeeperTakeover(db, threadId, former) : null;
      const update = standing.closed ? undefined
        : (owner.job !== "keeper" ? latestStatus(db, questId, threadId) : undefined) ?? standing.update;
      return {
        ...(update && { update }),
        questId, kind: questKind, name: standing.label, title: quest.title.split("\n", 1)[0].trim() || standing.label,
        shortName: quest.shortName, keeper, former, failure, state, reason: standing.reason, paused, openAsks, keeperActive,
        holderName: holder?.job === "keeper" ? holder.name : null,
        takeover: takeover && { ...takeover, line: takeoverWords(takeover.line, takeover.reason) },
        job: owner.job === "keeper" && questKind === "home" ? "home-keeper" : owner.job,
        questWidget: settings.read().questWidget, rowHidden: await rowHidden(threadId),
        steps: questKind !== "home" && !former ? steps.map(({ id, status }) => ({ id, status })) : [],
        homeCount: questKind === "home" && !former ? listQuests(db).filter(row => row.kind !== "home" && row.state === "open").length : 0,
        workerStep: owner.job !== "keeper" ? workerStep : null,
      } satisfies ThreadContext;
    },
    async "thread.setQuestRow"({ threadId, hidden }, { experimental_caller }) {
      check(experimental_caller.kind);
      if (settings.read().questWidget !== "row") throw new experimental_PluginRpcRefusal({
        code: "forbidden", message: "Select Tavern row under Quest widget in Tavern settings first.",
      });
      const owner = resolveThreadIdentity(db, threadId);
      if (!owner || owner.job === "descendant") throw new experimental_PluginRpcRefusal({
        code: "not_found", message: "This thread is not linked to a Tavern quest.",
      });
      const next = hidden ?? !await rowHidden(threadId);
      const tag = questRowTag(threadId);
      if (next) await bb.storage.kv.set(tag, true);
      else await bb.storage.kv.delete(tag);
      bb.rpc.experimental_invalidate([tag]);
      return { hidden: next };
    },
    async "thread.workerRecord"({ threadId }, { experimental_caller }) {
      check(experimental_caller.kind);
      const record = ownWorkerRecord(db, threadId);
      if (!record) return null;
      return { ...record, currentCost: record.costAtEnd === null ? await spend.workerCost(threadId) : null };
    },
    "thread.workerBrief"({ threadId }, { experimental_caller }) {
      check(experimental_caller.kind);
      return workerBrief(db, threadId) ?? null;
    },
    async "thread.decisions"({ threadId }, { experimental_caller }) {
      check(experimental_caller.kind);
      const owner = resolveThreadIdentity(db, threadId);
      const keeper = owner?.job === "keeper" && owner.state === "current" ? owner : undefined;
      const read = async () => {
        const localHeld = keeper ? heldByThread.all(threadId) : [];
        const settingsAsks = (await pendingSettings(settings, keeper ? undefined : threadId)).filter(row =>
          !keeper || row.threadId && resolveThreadIdentity(db, row.threadId)?.questId === keeper.questId);
        return { localHeld, settingsAsks };
      };
      const { localHeld, settingsAsks } = await read();
      const ids = await anchors(bb, threadId, [
        ...localHeld.flatMap(row => row.callAt === null || row.messageId ? [] : [row.callAt]),
        ...settingsAsks.flatMap(row => row.threadId === threadId && !settingAnchor.get(row.id) ? [row.createdAt] : []),
      ]);
      if (keeper && resolveThreadIdentity(db, threadId)?.state !== "current") return [];
      const all = await read();
      const byId = new Map((keeper ? asks.list(keeper.questId) : asks.forThread(threadId)).map(item => [item.id, item]));
      for (const row of all.localHeld) {
        const item = asks.get(row.id, threadId);
        if (item && (item.status !== "open" || !byId.has(row.id))) byId.set(row.id, item);
      }
      const held = new Map(all.localHeld.map(row => [row.id, row]));
      const choices: ThreadDecision[] = [...byId.values()].map(item => {
        const row = held.get(item.id);
        const issuer = row?.issuer && resolveThreadIdentity(db, row.issuer);
        const via = issuer && issuer.job === "keeper" && issuer.questKind === "home" ? issuer.name : undefined;
        const found = row?.callAt != null && !row.messageId ? ids.get(row.callAt) : undefined;
        if (row && found) saveHoldAnchor.run(found, row.heldId);
        return { kind: "ask", item, messageId: row?.messageId ?? found ?? null, ...(via && { via }) };
      });
      for (const item of all.settingsAsks) {
        const found = item.threadId === threadId ? ids.get(item.createdAt) : undefined;
        if (found) saveSettingAnchor.run(found, item.id);
        choices.push({ kind: "settings", item, messageId: item.threadId === threadId && !isSetupThread(db, threadId) ? settingAnchor.get(item.id) ?? null : null });
      }
      return choices.sort((a, b) => compareAsks(
        { ...a.item, questId: a.kind === "ask" ? a.item.questId : "" },
        { ...b.item, questId: b.kind === "ask" ? b.item.questId : "" },
      ));
    },
    async "thread.receipts"({ threadId }, { experimental_caller }) {
      check(experimental_caller.kind);
      await Promise.all([
        resolveDeliveryReceipts(bb, db, threadId), resolveActReceipts(db, threadId, times => anchors(bb, threadId, times)),
      ]);
      return readReceipts(db, threadId);
    },
  });
}
