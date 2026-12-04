import { randomUUID } from "node:crypto";
import { experimental_PluginRpcRefusal, type BbPluginApi, type MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { progress } from "../core/journal.ts";
import type { JournalStore } from "../store/journal.ts";
import type { LedgerSection } from "../core/ledger.ts";
import { nextName } from "../core/names.ts";
import { changePlan, type PlanChange } from "../core/plan.ts";
import { transitionQuest } from "../core/quest.ts";
import { projectStanding } from "../core/standing.ts";
import { withinBytes } from "../core/text.ts";
import { readOpenAsks, withdrawAsk } from "../store/asks.ts";
import type { Database } from "../store/db.ts";
import { appendHistory, readHistory } from "../store/history.ts";
import { countOpenAsks, observedCloseFacts, readLedger, readWorkerLedger } from "../store/ledger.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readPlan, writePlan } from "../store/plans.ts";
import { createQuest, listQuests, readQuest } from "../store/quests.ts";
import { readSlot } from "../store/slots.ts";
import { releaseWorker } from "../store/workers.ts";
import { refuseFencedKeeper, resolveThreadIdentity } from "./identity.ts";
import { classifyDispatch } from "./provenance.ts";
import type { QuestSettings } from "./quest-settings.ts";
import { requireBytes, type Limits } from "./limit-settings.ts";

type Start = { goal: string; projectId?: string; threadId?: string };
export type CloseClaims = { summary: string; doneWhen: { id: string; evidence: string }[]; notDone: string };

export function createQuestService(
  bb: BbPluginApi, db: Database, identity: PluginIdentity, journal: JournalStore,
  settings: () => Promise<QuestSettings & Limits>, now = Date.now, askChanged?: (id: string) => void,
) {
  const starting = new Map<string, { goal: string; projectId: string; bound?: ReturnType<typeof bind> }>();
  function requireQuest(questId: QuestId) {
    const quest = readQuest(db, questId);
    if (!quest) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Quest not found." });
    return quest;
  }

  function bind(threadId: ThreadId, goal: string, kickoff: boolean) {
    return db.transaction(() => {
      if (resolveThreadIdentity(db, threadId)) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: "This thread already belongs to a Tavern quest." });
      }
      const used = db.prepare<[], string>("SELECT name FROM slots").pluck().all();
      const name = nextName("keeper", used);
      const at = now();
      const title = withinBytes(goal.split("\n", 1)[0], 200);
      const shortName = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "quest";
      const quest = createQuest(db, {
        kind: "quest", title, shortName, mandate: goal, keeper: { name, threadId },
      }, at);
      appendHistory(db, { questId: quest.questId, at, kind: kickoff ? "quest-started" : "quest-adopted", detail: { threadId, name } });
      return { quest, keeper: readSlot(db, quest.questId)! };
    }).immediate();
  }

  async function start({ goal, projectId, threadId }: Start) {
    const body = goal.trim();
    if (!body || (!threadId && !projectId)) {
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Provide a goal and a project or a thread." });
    }
    if (threadId) {
      const thread = await bb.sdk.threads.get({ threadId });
      if (projectId && thread.projectId !== projectId) {
        throw new experimental_PluginRpcRefusal({ code: "invalid", message: "This thread is not in that project." });
      }
      if (thread.providerId !== "pi" || thread.archivedAt !== null || thread.deletedAt !== null ||
          !["idle", "pending", "error"].includes(thread.runtime.displayStatus)) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: "Choose a Pi thread that is not running or archived." });
      }
      return bind(thread.id, body, false);
    }

    const { keeperModel, keeperReasoning } = await settings();
    const token = randomUUID();
    const pending: { goal: string; projectId: string; bound?: ReturnType<typeof bind> } = { goal: body, projectId: projectId! };
    starting.set(token, pending);
    try {
      const thread = await bb.sdk.threads.spawn({
        projectId: pending.projectId, providerId: "pi", environment: { type: "project-default" },
        title: withinBytes(body.split("\n", 1)[0], 200), prompt: body,
        pluginMetadata: {}, pluginSubmission: { pluginId: identity.pluginId, data: token },
        ...(keeperModel.trim() ? { model: keeperModel.trim() } : {}),
        ...(keeperReasoning.trim() ? { reasoningLevel: keeperReasoning.trim() } : {}),
      });
      if (pending.bound?.keeper.threadId !== thread.id) throw new Error("BB did not bind the Keeper before its first turn.");
      return pending.bound;
    } finally {
      starting.delete(token);
    }
  }

  function bindFirstTurn(context: MessageDispatchHookContext) {
    const { thread, experimental_submission: submission } = context;
    if (thread.originPluginId !== identity.pluginId || resolveThreadIdentity(db, thread.id)) return;
    const pending = submission?.pluginId === identity.pluginId && typeof submission.data === "string"
      ? starting.get(submission.data) : undefined;
    if (!pending || pending.bound || pending.projectId !== thread.projectId || thread.providerId !== "pi") {
      return { action: "reject" as const, message: "Tavern could not bind this thread before its first turn. Start the quest again." };
    }
    pending.bound = bind(thread.id, pending.goal, true);
  }

  async function adoptOnFirstMessage(context: MessageDispatchHookContext): Promise<void> {
    const { thread } = context;
    if (context.attempt !== "start-turn" || thread.status !== "pending" || thread.providerId !== "pi" ||
        thread.originPluginId !== null || thread.originKind !== null || thread.parentThreadId !== null ||
        resolveThreadIdentity(db, thread.id)) return;
    const typed = classifyDispatch(context).find(({ kind, text }) => kind === "typed" && text.trim());
    if (!typed || (await settings()).defaultJob !== "keeper" || resolveThreadIdentity(db, thread.id)) return;
    bind(thread.id, typed.text.trim(), false);
  }

  function keeperQuest(threadId: ThreadId): QuestId {
    const owner = resolveThreadIdentity(db, threadId);
    if (owner?.job !== "keeper") throw new Error("Only the quest's current Keeper can use this tool.");
    if (owner.state === "fenced") refuseFencedKeeper(db, threadId);
    return owner.questId;
  }

  async function plan(threadId: ThreadId, change: PlanChange) {
    const { planItemBytes } = await settings();
    return db.transaction(() => {
      const questId = keeperQuest(threadId);
      if (requireQuest(questId).state === "closed") throw new Error("The quest is closed. A new message from the user reopens it.");
      requireBytes("Plan item text", change.text?.trim(), planItemBytes);
      const previous = readPlan(db, questId);
      const next = changePlan(previous, change);
      if (previous !== next) {
        writePlan(db, questId, next);
        appendHistory(db, { questId, at: now(), kind: "plan-changed", detail: {
          threadId, section: change.section, id: change.id, changeCount: next.changeCount, removed: change.remove === true,
        } });
      }
      return { changeCount: next.changeCount };
    }).immediate();
  }

  async function close(questId: QuestId, claims: CloseClaims) {
    const current = requireQuest(questId);
    if (current.kind === "quest" && current.state === "closed") return { questId, state: current.state };
    const { closeSummaryBytes, reportEvidenceBytes } = await settings();
    const { result, openAsks, workers } = db.transaction(() => {
      const quest = requireQuest(questId);
      const state = transitionQuest(quest.kind, quest.state, "close");
      if (quest.state === state) return { result: { questId, state }, openAsks: [], workers: [] };
      requireBytes("Close summary", claims.summary, closeSummaryBytes);
      requireBytes("Not-done summary", claims.notDone, closeSummaryBytes);
      for (const { evidence } of claims.doneWhen) requireBytes("Done-when evidence", evidence, reportEvidenceBytes);
      const doneWhen = readPlan(db, questId).doneWhen;
      const claimed = new Set(claims.doneWhen.map(({ id }) => id));
      if (claimed.size !== claims.doneWhen.length || claimed.size !== doneWhen.length ||
          doneWhen.some(({ id }) => !claimed.has(id))) {
        throw new Error("Name every done-when item once and include evidence or 'not met'. Read the current plan in the ledger.");
      }
      const at = now();
      const openAsks = readOpenAsks(db, questId);
      for (const ask of openAsks) {
        if (!ask.heldActId) withdrawAsk(db, ask, "The quest closed", at);
      }
      const workers = db.prepare<[QuestId], ThreadId>(
        "SELECT thread_id FROM workers WHERE quest_id = ? AND state <> 'released'",
      ).pluck().all(questId);
      for (const worker of workers) releaseWorker(db, questId, worker, at);
      db.prepare("UPDATE quests SET state = ? WHERE quest_id = ?").run(state, questId);
      appendHistory(db, { questId, at, kind: "quest-closed", detail: { claims, observed: observedCloseFacts(db, questId) } });
      return { result: { questId, state }, openAsks, workers };
    }).immediate();
    for (const ask of openAsks) askChanged?.(ask.id);
    for (const threadId of workers) {
      try { await bb.sdk.threads.stop({ threadId }); }
      catch (error) { bb.log.warn(`Tavern closed the quest but could not stop released worker ${threadId}: ${String(error)}`); }
    }
    return result;
  }

  async function status(questId?: QuestId) {
    const { blockedMinutes } = await settings();
    const selected = questId ? [requireQuest(questId)] : listQuests(db);
    const results = [];
    for (const { questId: id, state } of selected) {
      const keeper = readSlot(db, id)!;
      let thread: Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>> | undefined;
      try {
        if (state !== "closed") thread = await bb.sdk.threads.get({ threadId: keeper.threadId });
      } catch (error) {
        if (!(error instanceof Error && "status" in error && (error.status === 404 || error.status === 410))) throw error;
      }
      const quest = requireQuest(id);
      const history = readHistory(db, id, 1);
      const plan = readPlan(db, id);
      const closed = quest.state === "closed";
      const display = thread?.runtime.displayStatus;
      const steps = progress(journal.read(keeper.threadId));
      results.push({ quest, keeper, ...projectStanding({
        closed, paused: deliveryHeld(db, id), openAsks: countOpenAsks(db, id),
        keeperFailed: !closed && (!thread || thread.deletedAt !== null || thread.archivedAt !== null ||
          db.prepare("SELECT 1 FROM thread_failures WHERE thread_id = ? AND final = 1").get(keeper.threadId) !== undefined),
        keeperActive: display === "active" || display === "starting" || display === "provisioning",
        blockedSteps: steps.blocked,
        openSteps: steps.done < steps.total ||
          plan.doneWhen.length > 0 || plan.deliverables.some(({ state }) => state === "claimed"),
        lastActivityAt: Math.max(history[0]?.at ?? 0, thread?.updatedAt ?? 0), now: now(), blockedMinutes,
      }) });
    }
    return results;
  }

  async function ledger(threadId: ThreadId, section: LedgerSection, offset: number) {
    const { ledgerPageBytes } = await settings();
    const owner = resolveThreadIdentity(db, threadId);
    const page = owner && owner.job !== "keeper" && owner.job !== "descendant" && owner.state !== "fenced"
      ? readWorkerLedger(db, threadId, owner.questId, section, offset)
      : readLedger(db, keeperQuest(threadId), section, offset);
    const result = JSON.stringify(page);
    requireBytes("Ledger page", result, ledgerPageBytes);
    return result;
  }
  return { start, bindFirstTurn, adoptOnFirstMessage, keeperQuest, plan, ledger, close, status };
}

export type QuestService = ReturnType<typeof createQuestService>;

export function reopenQuest(db: Database, questId: QuestId, threadId: ThreadId, at: number, messageAt: number): void {
  const quest = readQuest(db, questId);
  if (quest?.state !== "closed") return;
  const closedAt = db.prepare<[QuestId], number>(
    "SELECT at FROM history WHERE quest_id = ? AND kind = 'quest-closed' ORDER BY id DESC LIMIT 1",
  ).pluck().get(questId);
  if (closedAt !== undefined && messageAt < closedAt) return;
  db.transaction(() => {
    db.prepare("UPDATE quests SET state = ? WHERE quest_id = ?").run(transitionQuest(quest.kind, quest.state, "reopen"), questId);
    appendHistory(db, { questId, at, kind: "quest-reopened", detail: { threadId } });
  }).immediate();
}
