import { randomUUID } from "node:crypto";
import { experimental_PluginRpcRefusal, type BbPluginApi, type MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { progress } from "../core/journal.ts";
import type { JournalStore } from "../store/journal.ts";
import type { LedgerSection } from "../core/ledger.ts";
import { pickKeeperName } from "../core/names.ts";
import { changePlan, type PlanChange } from "../core/plan.ts";
import { transitionQuest, type QuestKind } from "../core/quest.ts";
import { questSlug } from "../core/quest-name.ts";
import { projectStanding } from "../core/standing.ts";
import { withinBytes } from "../core/text.ts";
import { readOpenAsks, withdrawAsk } from "../store/asks.ts";
import type { Database } from "../store/db.ts";
import { appendHistory, readHistory } from "../store/history.ts";
import { oldestOpenAsk, observedCloseFacts, readLedger, readWorkerLedger } from "../store/ledger.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import { deliveryHeld } from "../store/pause.ts";
import { enqueueWake } from "../store/outbox.ts";
import { readPlan, writePlan } from "../store/plans.ts";
import { createQuest, listQuests, readHome, readQuest } from "../store/quests.ts";
import { keeperNameUses, readSlot, recordKeeperDeletion } from "../store/slots.ts";
import { cancelWakes } from "../store/wakes.ts";
import { releaseWorker } from "../store/workers.ts";
import { checkPlacedRelease } from "./placed-release.ts";
import { refuseFencedKeeper, resolveThreadIdentity } from "./identity.ts";
import { classifyDispatch } from "./provenance.ts";
import type { Settings } from "../core/settings.ts";
import { requireBytes } from "./limit-settings.ts";
import type { Ravens } from "./ravens/reader.ts";
import { ravenLead } from "../core/raven.ts";
import { ravenPending, readRaven, routeRaven } from "../store/ravens.ts";

type Start = { goal: string; name?: string; projectId?: string; threadId?: string };
type ManagedStart = { goal: string; name?: string; projectId: string; kind: QuestKind; startedBy?: ThreadId; outpostId?: QuestId; openingAskId?: string; ravenId?: string };
export type CloseClaims = { summary: string; doneWhen: { id: string; evidence: string }[]; notDone: string };

export function createQuestService(
  bb: BbPluginApi, db: Database, identity: PluginIdentity, journal: JournalStore,
  settings: () => Promise<Readonly<Settings>>, ravens: Pick<Ravens, "routed" | "result">, now = Date.now, askChanged?: (id: string) => void,
) {
  const starting = new Map<string, ManagedStart & { bound?: ReturnType<typeof bind> }>();
  bb.events.on("thread.deleted", ({ thread }) => { recordKeeperDeletion(db, thread.id, thread.deletedAt ?? now()); });
  function requireQuest(questId: QuestId) {
    const quest = readQuest(db, questId);
    if (!quest) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Quest not found." });
    return quest;
  }

  function bind(threadId: ThreadId, projectId: string | null, goal: string, name: string | undefined, launch?: ManagedStart) {
    return db.transaction(() => {
      if (resolveThreadIdentity(db, threadId)) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: "This thread already belongs to a Tavern quest." });
      }
      const keeperName = pickKeeperName(keeperNameUses(db), null);
      const at = now();
      const kind = launch?.kind ?? "quest";
      const title = kind === "home" ? "Tavern home" : withinBytes(goal.split("\n", 1)[0], 200);
      const quest = createQuest(db, {
        kind, title, name, mandate: goal, keeper: { name: keeperName, threadId }, projectId,
        outpostId: launch?.outpostId, openingAskId: launch?.openingAskId,
      }, at);
      if (launch?.ravenId && !routeRaven(db, launch.ravenId, quest.questId))
        throw new Error("The raven already has an outcome.");
      appendHistory(db, { questId: quest.questId, at, kind: launch ? `${kind}-started` : "quest-adopted",
        detail: { threadId, name: keeperName, ...(launch?.startedBy && { startedBy: launch.startedBy }),
          ...(launch?.openingAskId && { askId: launch.openingAskId }), ...(launch?.ravenId && { ravenId: launch.ravenId }) } });
      return { quest, keeper: readSlot(db, quest.questId)! };
    }).immediate();
  }

  async function start({ goal, name, projectId, threadId }: Start) {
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
      return bind(thread.id, thread.projectId, body, name);
    }
    return startManaged({ goal: body, name, projectId: projectId!, kind: "quest" });
  }

  async function startManaged(options: ManagedStart) {
    if (options.kind === "home" && (readHome(db) || [...starting.values()].some(({ kind }) => kind === "home"))) {
      throw new experimental_PluginRpcRefusal({ code: "conflict", message: "Tavern already has a home Keeper." });
    }
    const { ravenId } = options;
    const raven = ravenId ? readRaven(db, ravenId) : undefined;
    if (ravenId && (options.kind !== "quest" || !ravenPending(raven)))
      throw new Error("Choose a waiting raven without an outcome to start a quest.");
    if (ravenId && [...starting.values()].some(launch => launch.ravenId === ravenId))
      throw new Error("A quest is already starting from this raven.");
    const token = randomUUID();
    const pending: ManagedStart & { bound?: ReturnType<typeof bind> } = { ...options };
    starting.set(token, pending);
    try {
      const { keeperModel, keeperReasoning, wakeBytes } = await settings();
      const { goal: body, kind, outpostId } = options;
      const charter = outpostId ? requireQuest(outpostId) : undefined;
      if (charter && charter.kind !== "outpost") throw new Error("Choose an outpost for this quest.");
      const thread = await bb.sdk.threads.spawn({
        projectId: pending.projectId, providerId: "pi", environment: { type: "project-default" },
        title: kind === "home" ? "Tavern home Keeper" : withinBytes(body.split("\n", 1)[0], 200),
        prompt: [body, charter ? `Outpost charter:\n${charter.mandate}` : "",
          raven ? withinBytes(ravenLead(raven), wakeBytes) : ""].filter(Boolean).join("\n\n"),
        pluginMetadata: {}, pluginSubmission: { pluginId: identity.pluginId, data: token },
        ...(keeperModel.trim() ? { model: keeperModel.trim() } : {}),
        ...(keeperReasoning.trim() ? { reasoningLevel: keeperReasoning.trim() } : {}),
      });
      if (pending.bound?.keeper.threadId !== thread.id) throw new Error("BB did not bind the Keeper before its first turn.");
      if (ravenId) await ravens.routed(ravenId);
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
    const starter = pending?.startedBy && !pending.openingAskId ? resolveThreadIdentity(db, pending.startedBy) : undefined;
    if (!pending || pending.bound || pending.projectId !== thread.projectId || thread.providerId !== "pi" ||
        (pending.startedBy && !pending.openingAskId && (starter?.questKind !== "home" || starter.job !== "keeper" || starter.state !== "current"))) {
      return { action: "reject" as const, message: "Tavern could not bind this thread before its first turn. Start the quest again." };
    }
    if (pending.ravenId && !ravenPending(readRaven(db, pending.ravenId))) {
      return { action: "reject" as const, message: "The raven already has an outcome." };
    }
    pending.bound = bind(thread.id, thread.projectId, pending.goal, pending.name, pending);
  }

  async function adoptOnFirstMessage(context: MessageDispatchHookContext): Promise<void> {
    const { thread } = context;
    if (context.attempt !== "start-turn" || thread.status !== "pending" || thread.providerId !== "pi" ||
        thread.originPluginId !== null || thread.originKind !== null || thread.parentThreadId !== null ||
        resolveThreadIdentity(db, thread.id)) return;
    const typed = classifyDispatch(context).find(({ kind, text }) => kind === "typed" && text.trim());
    if (!typed || (await settings()).defaultJob !== "keeper" || resolveThreadIdentity(db, thread.id)) return;
    bind(thread.id, thread.projectId, typed.text.trim(), undefined);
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
      const quest = requireQuest(questId);
      if (quest.state === "closed") throw new Error("The quest is closed. A new message from the user reopens it.");
      if (quest.kind === "home" && change.section !== "notes") throw new Error("The home plan holds notes only.");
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

  function rename(questId: QuestId, name: string) {
    return db.transaction(() => {
      const quest = requireQuest(questId);
      if (quest.kind !== "quest" || quest.state !== "open") throw new Error("Only an open quest can be renamed.");
      db.prepare("UPDATE quests SET name = ?, short_name = ? WHERE quest_id = ?").run(name, questSlug(name), questId);
      appendHistory(db, { questId, at: now(), kind: "quest-renamed", detail: { from: quest.name, name } });
      return { questId };
    }).immediate();
  }

  async function close(questId: QuestId, input: CloseClaims | { dropped: string }) {
    const current = requireQuest(questId);
    const placedWorkers = db.prepare<[QuestId], ThreadId>(
      "SELECT thread_id FROM workers WHERE quest_id = ? AND placement_rule IS NOT NULL",
    ).pluck();
    const placed = new Map(await Promise.all(placedWorkers.all(questId).map(async threadId =>
      [threadId, await checkPlacedRelease(bb, threadId)] as const)));
    if (current.kind === "quest" && current.state === "closed") {
      for (const [threadId, archive] of placed) if (archive) await bb.sdk.threads.archive({ threadId });
      return { questId, state: current.state };
    }
    const { closeSummaryBytes, reportEvidenceBytes } = await settings();
    const { result, openAsks, workers, closed, summary } = db.transaction(() => {
      if (placedWorkers.all(questId).some(threadId => !placed.has(threadId))) {
        throw new Error("Another placed worker joined while closing. Close the quest again to check its checkout.");
      }
      const quest = requireQuest(questId);
      const state = transitionQuest(quest.kind, quest.state, "close");
      if (quest.state === state) return { result: { questId, state }, openAsks: [], workers: [], closed: false, summary: "" };
      const doneWhen = readPlan(db, questId).doneWhen;
      const dropped = "dropped" in input;
      const claims = dropped ? { summary: input.dropped, notDone: "Quest dropped without claiming completion.",
        doneWhen: doneWhen.map(({ id }) => ({ id, evidence: "not met" })) } : input;
      requireBytes("Close summary", claims.summary, closeSummaryBytes);
      requireBytes("Not-done summary", claims.notDone, closeSummaryBytes);
      for (const { evidence } of claims.doneWhen) requireBytes("Done-when evidence", evidence, reportEvidenceBytes);
      const claimed = new Set(claims.doneWhen.map(({ id }) => id));
      if (claimed.size !== claims.doneWhen.length || claimed.size !== doneWhen.length ||
          doneWhen.some(({ id }) => !claimed.has(id))) {
        throw new Error("Name every done-when item once and include evidence or 'not met'. Read the current plan in the ledger.");
      }
      const at = now();
      const openAsks = readOpenAsks(db, questId);
      for (const ask of openAsks) {
        if (!ask.heldActId) withdrawAsk(db, ask, dropped ? "The quest was dropped" : "The quest closed", at);
      }
      cancelWakes(db, { questId }, "quest closed", at);
      const workers = db.prepare<[QuestId], ThreadId>(
        "SELECT thread_id FROM workers WHERE quest_id = ? AND state <> 'released'",
      ).pluck().all(questId);
      for (const worker of workers) releaseWorker(db, questId, worker, at);
      db.prepare("UPDATE quests SET state = ? WHERE quest_id = ?").run(state, questId);
      appendHistory(db, { questId, at, kind: "quest-closed", detail: { claims, observed: observedCloseFacts(db, questId), ...(dropped && { dropped }) } });
      const home = readHome(db);
      if (home) enqueueWake(db, { id: randomUUID(), questId: home.questId, kind: "quest-closed",
        event: `Quest ${questId} (${quest.title}) ${dropped ? "dropped" : "closed"}. ${claims.summary}` }, at);
      return { result: { questId, state }, openAsks, workers, closed: true, summary: claims.summary };
    }).immediate();
    for (const ask of openAsks) askChanged?.(ask.id);
    if (closed) await ravens.result(questId, summary);
    for (const threadId of workers) {
      if (placed.has(threadId)) continue;
      try { await bb.sdk.threads.stop({ threadId }); }
      catch (error) { bb.log.warn(`Tavern closed the quest but could not stop released worker ${threadId}: ${String(error)}`); }
    }
    for (const [threadId, archive] of placed) {
      if (!archive) continue;
      try { await bb.sdk.threads.archive({ threadId }); }
      catch (error) {
        throw new Error(`The quest is closed, but placed worker ${threadId} was not archived; retry close. ${String(error)}`);
      }
    }
    return result;
  }

  type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;
  const keeperReads = new Map<ThreadId, Promise<Thread | undefined>>();
  function keeperThread(threadId: ThreadId) {
    const current = keeperReads.get(threadId);
    if (current) return current;
    const read = bb.sdk.threads.get({ threadId }).catch((error: unknown) => {
      if (!retiredThread(error)) throw error;
      return undefined;
    }).finally(() => {
      if (keeperReads.get(threadId) === read) keeperReads.delete(threadId);
    });
    keeperReads.set(threadId, read);
    return read;
  }

  async function standing(questId?: QuestId, page?: { offset: number; size: number }) {
    const { blockedMinutes } = await settings();
    const rows = questId ? [requireQuest(questId)] : listQuests(db);
    const selected = page ? rows.filter(({ kind }) => kind !== "home").slice(page.offset, page.offset + page.size) : rows;
    return Promise.all(selected.map(async ({ questId: id, state }) => {
      let keeper = readSlot(db, id)!;
      let thread = state !== "closed" ? await keeperThread(keeper.threadId) : undefined;
      let current = readSlot(db, id)!;
      // A handoff may finish while bb looks up the old thread.
      while (keeper.threadId !== current.threadId) {
        keeper = current;
        thread = await keeperThread(keeper.threadId);
        current = readSlot(db, id)!;
      }
      const quest = requireQuest(id);
      const history = readHistory(db, id, 1);
      const plan = readPlan(db, id);
      const closed = quest.state === "closed";
      const display = thread?.runtime.displayStatus;
      const steps = progress(journal.read(keeper.threadId));
      const { count, oldestAt } = oldestOpenAsk(db, id);
      const facts = projectStanding({
        closed, paused: deliveryHeld(db, id), openAsks: count,
        keeperFailed: !closed && (!thread || thread.deletedAt !== null || thread.archivedAt !== null || finalFailure(db, keeper.threadId)),
        keeperActive: display === "active" || display === "starting" || display === "provisioning",
        blockedSteps: steps.blocked,
        openSteps: steps.done < steps.total ||
          plan.doneWhen.length > 0 || plan.deliverables.some(({ state }) => state === "claimed"),
        lastActivityAt: Math.max(history[0]?.at ?? 0, thread?.updatedAt ?? 0), now: now(), blockedMinutes,
      });
      const liveness = facts.keeperFailed ? "Failed" as const : closed ? "Closed" as const : display === "stopping" ? "Stopping" as const
        : facts.paused ? "Held" as const : facts.keeperActive ? "Working" as const : display === "pending" ? "Waiting" as const : "Idle" as const;
      return { quest, keeper, ...facts, blockedMinutes, oldestAt, liveness, keeperUpdatedAt: thread?.updatedAt ?? null };
    }));
  }

  async function status(questId?: QuestId, page?: { offset: number; size: number }) {
    return (await standing(questId, page)).map(({ blockedMinutes, oldestAt, liveness, keeperUpdatedAt: _keeperUpdatedAt, ...row }) => row);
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
  return { start, startManaged, bindFirstTurn, adoptOnFirstMessage, keeperQuest, plan, ledger, close, rename,
    drop: (questId: QuestId, reason: string) => close(questId, { dropped: reason }), status, standing,
    forgetKeeperReads: () => keeperReads.clear() };

}

export type QuestService = ReturnType<typeof createQuestService>;

export function retiredThread(error: unknown): boolean {
  return error instanceof Error && "status" in error && (error.status === 404 || error.status === 410);
}

export function finalFailure(db: Database, threadId: ThreadId): boolean {
  return db.prepare("SELECT 1 FROM thread_failures WHERE thread_id = ? AND final = 1").get(threadId) !== undefined;
}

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
