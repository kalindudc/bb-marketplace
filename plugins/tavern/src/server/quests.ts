import { randomUUID } from "node:crypto";
import { experimental_PluginRpcRefusal, type BbPluginApi, type MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { AskEffect } from "../core/ask.ts";
import { checkedBy, earlierCheck } from "../core/completion-evidence.ts";
import { plainWords } from "../core/plain-words.ts";
import { charterOwnership, parseCharter, type Charter } from "../core/charter.ts";
import { checkCharterProbes, scheduleProbes } from "./probes.ts";
import { readCharter, writeCharter } from "../store/probes.ts";
import { progress } from "../core/journal.ts";
import type { JournalStore } from "../store/journal.ts";
import { LEDGER_PAGE_SIZE, ledgerPage, type LedgerSection } from "../core/ledger.ts";
import { autoClose, type AutoClose, type CloseClaims, type WorkFilters } from "../core/work.ts";
import { doneWhenProgress, evidenceIsCurrent, questProgress, setDoneWhenEvidence } from "../store/progress.ts";
import { createCompletionEvidence } from "./completion-evidence.ts";
import type { ForgeService } from "./forges/state.ts";
import { readWork, readWorkPage } from "../store/work.ts";
import { readForgeEvents } from "../store/forge-events.ts";
import type { StoredAsk } from "../store/asks.ts";
import type { Asks } from "./asks.ts";
import type { Work } from "./work.ts";
import { pickKeeperName } from "../core/names.ts";
import { doneWhenFromGoal } from "../core/done-when.ts";
import { changePlan, type Plan, type PlanChange } from "../core/plan.ts";
import { transitionQuest, type QuestKind } from "../core/quest.ts";
import { deriveQuestName, questSlug } from "../core/quest-name.ts";
import { draftChoice, draftGoal, HOME_ENTER_REFUSAL, QUEST_DRAFT_PROVIDER } from "../core/quest-draft.ts";
import { projectStanding, QUIET_MINUTES, turnFailureReason } from "../core/standing.ts";
import { withinBytes } from "../core/text.ts";
import { failAskEffect, readAsk, readOpenAsks, withdrawAsk } from "../store/asks.ts";
import type { Database } from "../store/db.ts";
import { voidKeeperGrants } from "../store/grants.ts";
import { appendHistory, readHistory, readHistoryPage } from "../store/history.ts";
import { oldestOpenAsk, observedCloseFacts, readLedger, readWorkerLedger } from "../store/ledger.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import { deliveryHeld, readGlobalPause, readQuestHold } from "../store/pause.ts";
import { readRecordedStanding, recordStanding, standingSweepTargets, standingWork } from "../store/standing.ts";
import { enqueueWake } from "../store/outbox.ts";
import { latestStatus } from "../store/status.ts";
import { readPlan, writePlan } from "../store/plans.ts";
import { createQuest, displayName, listQuests, questTwin, readHome, readQuest } from "../store/quests.ts";
import { keeperNameUses, readSlot, recordKeeperDeletion, reserveKeeperName } from "../store/slots.ts";
import { configuredNamePool } from "../store/member-names.ts";
import { createMemberTitles, keeperTask, memberTitle, rememberMemberTitle } from "./member-titles.ts";
import { cancelWakes } from "../store/wakes.ts";
import { releaseWorker } from "../store/workers.ts";
import { createWorkerLifecycle } from "./worker-hygiene.ts";
import { refuseFencedKeeper, resolveSetupIdentity, resolveThreadIdentity } from "./identity.ts";
import { classifyDispatch } from "./provenance.ts";
import type { Settings } from "../core/settings.ts";
import { requireBytes } from "./limit-settings.ts";
import type { Ravens } from "./ravens/reader.ts";
import type { Notes } from "./notes.ts";
import { ravenLead } from "../core/raven.ts";
import { ravenPending, readRaven, routeRaven } from "../store/ravens.ts";

type Start = { goal: string; name?: string; projectId?: string; threadId?: string; autoClose?: AutoClose };
type ManagedStart = { goal: string; charter?: Charter; limits?: Readonly<Settings>; name?: string; projectId: string; kind: QuestKind; startedBy?: ThreadId; outpostId?: QuestId; openingAskId?: string; ravenId?: string; autoClose?: AutoClose };
type CloseInput = CloseClaims | { dropped: string };

export function createQuestService(
  bb: BbPluginApi, db: Database, identity: PluginIdentity, journal: JournalStore,
  settings: () => Readonly<Settings>, ravens: Pick<Ravens, "routed" | "result">, now = Date.now, askChanged?: (id: string) => void,
  asks?: Asks, recipesFor?: Work["recipes"], saveCloseNote?: Notes["saveClose"],
  workerLifecycle = createWorkerLifecycle(bb, db, settings, now),
  forges?: Pick<ForgeService, "state">,
) {
  const completionEvidence = createCompletionEvidence(bb, db, settings, forges);
  type Launch = ManagedStart & { bound?: ReturnType<typeof bind>; keeper?: { name: string; title: string } };
  const starting = new Map<string, Launch>();
  const titles = createMemberTitles(bb, db, identity.pluginId);
  bb.events.on("thread.deleted", ({ thread }) => { recordKeeperDeletion(db, thread.id, thread.deletedAt ?? now()); });
  function requireQuest(questId: QuestId) {
    const quest = readQuest(db, questId);
    if (!quest) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Quest not found." });
    return quest;
  }

  function notifyOutpost(outpostId: QuestId | null, questId: QuestId, name: string, event: "started" | "closed", at: number) {
    if (!outpostId || readQuest(db, outpostId)?.state !== "open") return;
    appendHistory(db, { questId: outpostId, at, kind: `outpost-quest-${event}`, detail: { questId } });
    enqueueWake(db, { id: randomUUID(), questId: outpostId, kind: "outpost-quest",
      event: `Linked quest ${questId} (${name}) ${event}.` }, at);
  }

  const draftKeeper = (seed?: number) => pickKeeperName(keeperNameUses(db), null,
    configuredNamePool(db, settings(), "keeperNames"), seed === undefined ? Math.random : () => seed / 2 ** 32);

  function bind(threadId: ThreadId, projectId: string | null, goal: string, name: string | undefined, launch?: Launch, condition?: AutoClose, seed?: number) {
    return db.transaction(() => {
      if (resolveThreadIdentity(db, threadId) || resolveSetupIdentity(db, threadId)) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: "This thread already belongs to a Tavern quest." });
      }
      const kind = launch?.kind ?? "quest";
      const keeperName = launch?.keeper?.name ?? draftKeeper(seed);
      const at = now();
      const title = kind === "home" ? "Tavern home" : kind === "outpost" && name ? name : withinBytes(goal.split("\n", 1)[0], 200);
      const quest = createQuest(db, {
        kind, title, name, mandate: goal, keeper: { name: keeperName, threadId }, projectId,
        outpostId: launch?.outpostId, openingAskId: launch?.openingAskId,
      }, at);
      if (launch?.keeper) rememberMemberTitle(db, threadId, launch.keeper.title);
      if (kind === "outpost") {
        if (!launch?.charter || !launch.limits) throw new Error("An outpost needs an approved charter.");
        writeCharter(db, quest.questId, launch.charter);
        scheduleProbes(db, quest.questId, threadId, launch.charter, launch.limits, at);
      }
      if (condition) configureAutoClose(quest.questId, condition, "user at start");
      if (launch?.ravenId && !routeRaven(db, launch.ravenId, quest.questId))
        throw new Error("The raven already has an outcome.");
      appendHistory(db, { questId: quest.questId, at, kind: launch ? `${kind}-started` : "quest-adopted",
        detail: { threadId, name: keeperName, ...(launch?.startedBy && { startedBy: launch.startedBy }),
          ...(launch?.openingAskId && { askId: launch.openingAskId }), ...(launch?.ravenId && { ravenId: launch.ravenId }) } });
      notifyOutpost(quest.outpostId, quest.questId, quest.name, "started", at);
      const criteria = kind === "quest" ? doneWhenFromGoal(goal) : [];
      if (criteria.length) {
        const plan = criteria.reduce((plan, text, i) =>
          changePlan(plan, { basedOn: plan.changeCount, section: "doneWhen", id: `done-${i + 1}`, text }), readPlan(db, quest.questId));
        writePlan(db, quest.questId, plan);
        appendHistory(db, { questId: quest.questId, at, kind: "plan-changed", detail: {
          threadId, section: "doneWhen", changeCount: plan.changeCount, reason: "Done-when taken from the goal" } });
      }
      return { quest, keeper: readSlot(db, quest.questId)! };
    }).immediate();
  }

  async function start({ goal, name, projectId, threadId, autoClose: condition }: Start) {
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
      return bind(thread.id, thread.projectId, body, name, undefined, condition);
    }
    return startManaged({ goal: body, name, projectId: projectId!, kind: "quest", autoClose: condition });
  }

  async function startManaged(options: ManagedStart) {
    if (options.autoClose && (options.startedBy || options.kind !== "quest")) throw new Error("Only the user can set auto-close at quest start.");
    if (options.kind === "outpost" && options.startedBy) {
      const approved = options.openingAskId && readAsk(db, options.openingAskId);
      if (!approved || approved.threadId !== options.startedBy || approved.effect?.kind !== "open-outpost" ||
          approved.answer?.by !== "user" || approved.answer.option !== 1) throw new Error("Only the user can open an outpost.");
    }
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
    const pending: Launch = { ...options };
    let reserved: ReturnType<typeof reserveKeeperName> | undefined;
    starting.set(token, pending);
    try {
      const limits = pending.limits = await settings();
      const { keeperModel, keeperReasoning, wakeBytes } = limits;
      const { goal: body, kind, outpostId } = options;
      if (kind === "outpost") {
        const charter = pending.charter = parseCharter(options.charter ?? body, limits.outpostCharterBytes);
        checkCharterProbes(db, charter, limits);
      }
      const outpost = outpostId ? requireQuest(outpostId) : undefined;
      if (outpost && (outpost.kind !== "outpost" || outpost.state !== "open" || kind !== "quest")) throw new Error("Choose an open outpost for this quest.");
      const name = pending.name = kind === "home" ? "Tavern home" : options.name ?? deriveQuestName(body.split("\n", 1)[0]);
      reserved = reserveKeeperName(db, configuredNamePool(db, limits, kind === "home" ? "homeKeeperNames" : "keeperNames"));
      pending.keeper = { name: reserved.name, title: memberTitle(reserved.name, keeperTask({ kind, name })) };
      const thread = await bb.sdk.threads.spawn({
        projectId: pending.projectId, providerId: "pi", environment: { type: "project-default" },
        title: pending.keeper.title,
        prompt: [body, outpost ? `Outpost instructions:\n${readCharter(db, outpost.questId).instructions}` : "",
          raven ? withinBytes(ravenLead(raven, false), wakeBytes) : ""].filter(Boolean).join("\n\n"),
        pluginMetadata: {}, pluginSubmission: { pluginId: identity.pluginId, data: token },
        ...(keeperModel.trim() ? { model: keeperModel.trim() } : {}),
        ...(keeperReasoning.trim() ? { reasoningLevel: keeperReasoning.trim() } : {}),
      });
      if (pending.bound?.keeper.threadId !== thread.id) throw new Error("BB did not bind the Keeper before its first turn.");
      if (ravenId) await ravens.routed(ravenId, "", pending.openingAskId ? undefined : pending.startedBy);
      return pending.bound;
    } finally {
      reserved?.release();
      starting.delete(token);
    }
  }

  async function bindFirstTurn(context: MessageDispatchHookContext) {
    const { thread, experimental_submission: submission } = context;
    const data = submission?.pluginId === identity.pluginId ? submission.data : null;
    const explicit = data && typeof data === "object" && !Array.isArray(data) && data.action === "start-quest";
    const choices = [];
    const edited = new Map<number, string>();
    for (const [index, block] of context.input.blocks.entries()) {
      if (block.type !== "text" || block.visibility === "agent-only") continue;
      const pills = [];
      for (const { start, end, resource } of block.mentions) {
        if (resource.kind !== "plugin" || resource.pluginId !== identity.pluginId ||
            !resource.itemId.startsWith(`${QUEST_DRAFT_PROVIDER}:`)) continue;
        choices.push(draftChoice(resource.itemId));
        pills.push({ from: start, to: end });
      }
      if (pills.length) edited.set(index, draftGoal(block.text, pills));
    }
    if (explicit || choices.length) {
      const reject = (message: string) => ({ action: "reject" as const, message });
      const [choice] = choices;
      if (choices.length > 1 || (choices.length && !choice)) return reject("Remove the extra or invalid Tavern pill and try again.");
      if (!explicit && choice?.mode === "home") return reject(HOME_ENTER_REFUSAL);
      if (context.attempt !== "start-turn" || thread.status !== "pending" || thread.parentThreadId !== null ||
          context.initiator !== "user" || context.senderThreadId !== null || context.origin !== "app" ||
          resolveThreadIdentity(db, thread.id)) return reject("Start the quest from a new thread.");
      if (!thread.projectId || context.project.kind === "personal") return reject("Pick a project first.");
      if (thread.providerId !== "pi" || context.requestedExecution.providerId !== "pi") return reject("Select Pi to start the quest.");
      const goal = choices.length ? context.input.blocks.map((block, index) =>
        block.type === "text" && block.visibility !== "agent-only" ? edited.get(index) ?? block.text.trim() : "",
      ).filter(Boolean).join("\n") : context.input.text.trim();
      if (!goal) return reject("Write a goal first.");
      const { quest, keeper } = bind(thread.id, thread.projectId, goal, choice?.mode === "quest" ? choice.name : undefined,
        undefined, undefined, choice?.mode === "quest" ? choice.seed : undefined);
      const title = memberTitle(keeper.name, keeperTask(quest));
      try {
        await bb.sdk.threads.update({ threadId: thread.id, title });
        rememberMemberTitle(db, thread.id, title);
      } catch {
        bb.log.warn("Could not set the new Keeper’s thread title.");
      }
      return;
    }
    if (thread.originPluginId !== identity.pluginId || resolveThreadIdentity(db, thread.id)) return;
    const pending = submission?.pluginId === identity.pluginId && typeof submission.data === "string"
      ? starting.get(submission.data) : undefined;
    const starter = pending?.startedBy && !pending.openingAskId ? resolveThreadIdentity(db, pending.startedBy) : undefined;
    if (!pending?.keeper || pending.bound || pending.projectId !== thread.projectId || thread.providerId !== "pi" ||
        (pending.startedBy && !pending.openingAskId && (starter?.questKind !== "home" || starter.job !== "keeper" || starter.state !== "current"))) {
      return { action: "reject" as const, message: "Tavern could not bind this thread before its first turn. Start the quest again." };
    }
    if (pending.ravenId && !ravenPending(readRaven(db, pending.ravenId))) {
      return { action: "reject" as const, message: "The raven already has an outcome." };
    }
    pending.bound = bind(thread.id, thread.projectId, pending.goal, pending.name, pending, pending.autoClose);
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

  const showCriteria = (items: Plan["doneWhen"]) => items.map(({ id, text }) => `${id}: ${text}`).join("\n") || "(None)";

  function applyPlan(questId: QuestId, threadId: ThreadId, change: PlanChange, next: Plan) {
    const existing = change.remove && change.section === "notes" ? readPlan(db, questId).notes.find(item => item.id === change.id) : undefined;
    const noteTitle = change.section === "notes" ? (existing || next.notes.find(item => item.id === change.id))?.title : undefined;
    writePlan(db, questId, next);
    if (change.section === "doneWhen") {
      db.prepare("DELETE FROM done_when_evidence WHERE quest_id = ? AND criterion = ?").run(questId, change.id);
    }
    const at = now();
    const historyId = appendHistory(db, { questId, at, kind: "plan-changed", detail: {
      threadId, section: change.section, id: change.id, changeCount: next.changeCount, removed: change.remove === true,
      ...(noteTitle && { noteTitles: [noteTitle] }),
      ...(change.text !== undefined && !change.remove && { text: change.text }),
    } });
    const kind = change.section === "notes" && /^(decision|risk)-/.exec(change.id)?.[1];
    if (kind) appendHistory(db, { questId, at, kind, detail: { historyId } });
  }

  async function plan(threadId: ThreadId, change: PlanChange) {
    const { planItemBytes, planNotesBytes } = await settings();
    return db.transaction(() => {
      const questId = keeperQuest(threadId);
      const quest = requireQuest(questId);
      if (quest.state === "closed") throw new Error("The quest is closed. A new message from the user reopens it.");
      if (quest.kind === "home" && change.section !== "notes") throw new Error("The home plan holds notes only.");
      requireBytes("Plan item text", change.text?.trim(), planItemBytes);
      requireBytes("Plan note title", change.title, planItemBytes);
      const previous = readPlan(db, questId);
      const next = changePlan(previous, change, planNotesBytes);
      if (previous === next) return { changeCount: previous.changeCount };
      const condition = change.section === "doneWhen" && readAutoClose(questId);
      if (condition) {
        if (!asks) throw new Error("Tavern asks are not loaded.");
        const ask = asks.create(threadId, {
          question: "Change the auto-close criteria?",
          why: `Current done-when:\n${showCriteria(previous.doneWhen)}\n\nProposed done-when:\n${showCriteria(next.doneWhen)}`,
          options: [{ label: "Confirm", detail: "Use the proposed done-when list for auto-close." },
            { label: "Keep current list", detail: "Leave the criteria unchanged." }],
          recommendation: 2, meanwhile: "The current criteria stay in effect until you choose.",
        }, { kind: "auto-close-criteria", condition, revision: readSlot(db, questId)!.revision,
          change: { ...change, section: "doneWhen" } });
        return { changeCount: previous.changeCount, ask };
      }
      applyPlan(questId, threadId, change, next);
      return { changeCount: next.changeCount };
    }).immediate();
  }

  function saveCharter(questId: QuestId, threadId: ThreadId, charter: Charter, plan: Plan, config: Readonly<Settings>, askId?: string) {
    writeCharter(db, questId, charter);
    writePlan(db, questId, { ...plan, changeCount: plan.changeCount + 1 });
    const at = now();
    scheduleProbes(db, questId, threadId, charter, config, at);
    appendHistory(db, { questId, at, kind: "outpost-charter-changed", detail: { threadId, ...(askId && { askId }) } });
  }

  async function editCharter(threadId: ThreadId, { basedOn, id, text, remove }: { basedOn: number; id: string; text?: string; remove?: boolean }) {
    const config = await settings();
    return db.transaction(() => {
      const questId = keeperQuest(threadId);
      const quest = requireQuest(questId);
      if (quest.kind !== "outpost" || quest.state !== "open") throw new Error("Choose an open outpost.");
      if (remove || !text || (id !== "instructions" && id !== "ownership")) {
        throw new Error("Set charter instructions as text or ownership as JSON (paths, links, projects and probes).");
      }
      const plan = readPlan(db, questId);
      if (basedOn !== plan.changeCount) throw new Error("The plan changed. Read the charter again before editing.");
      const previous = readCharter(db, questId);
      const next = parseCharter(id === "instructions" ? { ...previous, instructions: text }
        : { ...previous, ...charterOwnership.partial().parse(JSON.parse(text)) }, config.outpostCharterBytes);
      if (JSON.stringify(previous) === JSON.stringify(next)) return { changeCount: basedOn };
      if (id === "instructions") {
        saveCharter(questId, threadId, next, plan, config);
        return { changeCount: basedOn + 1 };
      }
      checkCharterProbes(db, next, config);
      if (!asks) throw new Error("Tavern asks are not loaded.");
      const ask = asks.create(threadId, {
        question: "Change this outpost's ownership or probes?",
        why: next.instructions,
        options: [{ label: "Confirm", detail: "Apply the proposed charter." },
          { label: "Keep current charter", detail: "Do not make this change." }],
        recommendation: 2, meanwhile: "The current charter stays in place until you choose. Review any probe executable before confirming.",
      }, { kind: "outpost-charter", revision: readSlot(db, questId)!.revision, basedOn, charter: JSON.stringify(next), before: JSON.stringify(previous) });
      return { changeCount: basedOn, ask };
    }).immediate();
  }

  async function rename(questId: QuestId, name: string) {
    db.transaction(() => {
      const quest = requireQuest(questId);
      if (quest.kind !== "quest" || quest.state !== "open") throw new Error("Only an open quest can be renamed.");
      db.prepare("UPDATE quests SET name = ?, short_name = ? WHERE quest_id = ?").run(name, questSlug(name), questId);
      appendHistory(db, { questId, at: now(), kind: "quest-renamed", detail: { from: quest.name, name } });
    }).immediate();
    await titles.syncKeeper(questId);
    return { questId };
  }

  function readAutoClose(questId: QuestId) {
    return db.prepare<[QuestId], AutoClose | null>("SELECT auto_close FROM quests WHERE quest_id = ?").pluck().get(questId) ?? null;
  }

  function configureAutoClose(questId: QuestId, condition: AutoClose | null, source: string) {
    if (condition !== null) autoClose.parse(condition);
    db.transaction(() => {
      const quest = requireQuest(questId);
      if (quest.kind !== "quest" || quest.state !== "open") throw new Error("Choose an open quest.");
      db.prepare("UPDATE quests SET auto_close = ? WHERE quest_id = ?").run(condition, questId);
      appendHistory(db, { questId, at: now(), kind: "quest-auto-close-set", detail: { condition, source } });
    }).immediate();
    return { condition };
  }

  function proposeAutoClose(threadId: ThreadId, condition: AutoClose | null) {
    if (!asks) throw new Error("Tavern asks are not loaded.");
    const questId = keeperQuest(threadId);
    if (requireQuest(questId).kind !== "quest") throw new Error("Choose an open quest.");
    const { revision } = readSlot(db, questId)!;
    const doneWhen = readPlan(db, questId).doneWhen;
    return asks.create(threadId, {
      question: condition ? "Enable auto-close for this quest?" : "Disable auto-close for this quest?",
      why: condition ? `Close automatically once every done-when item has verified evidence.\n\n${showCriteria(doneWhen)}` : "Ask before closing, even if every done-when item is met.",
      options: [{ label: "Confirm", detail: "Apply this change." }, { label: "Keep current setting", detail: "Do not change auto-close." }],
      recommendation: 1, meanwhile: "Nothing changes before you choose.",
    }, { kind: "auto-close", revision, condition, before: readAutoClose(questId), ...(condition && { doneWhen }) });
  }

  function checkedClose(questId: QuestId, input: CloseInput, limits: Readonly<Settings>) {
    const doneWhen = readPlan(db, questId).doneWhen;
    const dropped = "dropped" in input;
    const claims = dropped ? { summary: input.dropped, notDone: "Quest dropped without claiming completion.",
      doneWhen: doneWhen.map(({ id }) => ({ id, evidence: "not met" })) } : input;
    requireBytes("Close summary", claims.summary, limits.closeSummaryBytes);
    requireBytes("Not-done summary", claims.notDone, limits.closeSummaryBytes);
    for (const { evidence } of claims.doneWhen) requireBytes("Done-when evidence", evidence, limits.reportEvidenceBytes);
    const refs = new Map(claims.doneWhen.map(({ id, evidence }) => [id, evidence]));
    if (refs.size !== claims.doneWhen.length || refs.size !== doneWhen.length || doneWhen.some(({ id }) => !refs.has(id))) {
      throw new Error("Name every done-when item once and include evidence or 'not met'. Read the current plan in the ledger.");
    }
    const evidence = doneWhenProgress(db, questId, dropped ? undefined : refs);
    return { claims: { ...claims, doneWhen: evidence.map(({ id, backing }) => ({ id, evidence: backing?.id ?? "not met" })) }, evidence };
  }

  async function requestClose(threadId: ThreadId, input: CloseInput) {
    const limits = await settings();
    const questId = keeperQuest(threadId);
    await workerLifecycle.checkPlacedQuest(questId);
    keeperQuest(threadId);
    const quest = requireQuest(questId);
    transitionQuest(quest.kind, quest.state, "close");
    if (quest.state === "closed") return { questId, state: quest.state };
    if (!asks) throw new Error("Tavern asks are not loaded.");
    const checked = checkedClose(questId, input, limits);
    const { claims } = checked;
    const dropped = "dropped" in input;
    const revision = readSlot(db, questId)!.revision;
    const plan = readPlan(db, questId).changeCount;
    let evidence = await completionEvidence(questId, checked.evidence, true);
    keeperQuest(threadId);
    if (requireQuest(questId).state !== "open" || readSlot(db, questId)?.revision !== revision ||
        readPlan(db, questId).changeCount !== plan) throw new Error("The quest changed while checking its evidence. Review the current plan and ask again.");
    if (!dropped) {
      saveEvidence(questId, claims);
      if (readAutoClose(questId) && evidence.length && evidence.every(evidenceIsCurrent)) {
        const closed = await close(questId, claims, { source: "auto-close", revision, plan });
        if (closed) return closed;
        keeperQuest(threadId);
        if (requireQuest(questId).state !== "open" || readPlan(db, questId).changeCount !== plan) {
          throw new Error("The quest changed while checking its evidence. Review the current plan and ask again.");
        }
        evidence = await completionEvidence(questId, checkedClose(questId, input, limits).evidence, true);
      }
    }
    const { lines, ready } = closeReview(questId, evidence, dropped, claims.notDone);
    return asks.create(threadId, {
      question: dropped ? "Drop this quest?" : "Close this quest?",
      why: [claims.summary, ...lines, ...closeRemaining(claims.notDone)].join("\n\n"),
      options: [{ label: "Close", detail: dropped ? "Drop the quest and release its workers." : "Close the quest and release its workers." },
        { label: "Keep open", detail: "Leave the quest running." }],
      recommendation: ready ? 1 : 2, meanwhile: "The quest stays open until you choose.",
    }, { kind: "quest-close", revision, plan, claims, dropped });
  }

  function closeRemaining(notDone?: string) {
    return notDone && !/^(?:none|nothing)[.!]?$/i.test(notDone) ? [`Not done: ${notDone}`] : [];
  }

  function closeReview(questId: QuestId, evidence: ReturnType<typeof doneWhenProgress>, dropped: boolean, notDone?: string) {
    const lines = evidence.map(({ text, backing }) => {
      const earlier = backing?.kind === "verdict" && earlierCheck(backing);
      const fact = backing?.kind === "verdict" ? earlier ? `${earlier}; ${checkedBy(backing)}` : `met, ${checkedBy(backing)}`
        : backing ? `met, ${plainWords(backing.title) || "work item"} ${backing.state === "deploy-failed" ? "merged" : backing.state}` : "not met";
      return `${plainWords(text).replace(/[.!?]+$/, "") || "Completion check"}: ${fact}.`;
    });
    if (evidence.some(({ backing }) => backing?.kind === "verdict" && backing.currentHead)) {
      lines.push("Ask for a re-check on the current head before closing.");
    }
    const unfinished = db.prepare(`SELECT 1 FROM work_items WHERE quest_id = ?
      AND state NOT IN ('merged', 'deployed', 'closed', 'reverted') LIMIT 1`).get(questId);
    const ready = !dropped && !closeRemaining(notDone).length && evidence.every(evidenceIsCurrent) && !unfinished;
    return { lines, ready };
  }

  async function requestHomeClose(threadId: ThreadId, questIds: QuestId[], input: Pick<CloseClaims, "summary"> & { notDone?: string }, dropped: boolean) {
    if (requireQuest(keeperQuest(threadId)).kind !== "home") throw new Error("Only the home Keeper can pass questIds.");
    if (!asks) throw new Error("Tavern asks are not loaded.");
    const limits = await settings();
    const rows = await Promise.all([...new Set(questIds)].map(async questId => (await standing(questId))[0]));
    const targets = await Promise.all(rows.map(async ({ quest, state, paused, liveness }) => {
      const { questId, kind, name } = quest;
      if (kind === "outpost") throw new Error("Outposts cannot close or drop. Only the user can retire them.");
      if (kind !== "quest" || requireQuest(questId).state !== "open") throw new Error("Choose open, finite quests.");
      const { revision } = readSlot(db, questId)!;
      const plan = readPlan(db, questId).changeCount;
      const { claims, evidence } = checkedClose(questId, dropped ? { dropped: input.summary } : {
        summary: input.summary, notDone: input.notDone ?? "See the done-when evidence.",
        doneWhen: doneWhenProgress(db, questId).map(({ id, backing }) => ({ id, evidence: backing?.id ?? "not met" })),
      }, limits);
      const { lines, ready } = closeReview(questId, await completionEvidence(questId, evidence, true), dropped, input.notDone);
      const status = liveness === "Failed" ? "Keeper failed" : state;
      const standingLabel = paused && state !== "Paused" ? `${status}, paused` : status;
      return { target: { questId, revision, plan, claims }, ready, details: [`${name} (${standingLabel})`, ...lines].join("\n") };
    }));
    const verb = dropped ? "Drop" : "Close";
    const selected = targets.length === 1 ? "this quest" : `${targets.length} quests`;
    return asks.create(threadId, {
      question: `${verb} ${selected}?`,
      why: [input.summary, ...targets.map(row => row.details), ...closeRemaining(input.notDone)].join("\n\n"),
      options: [{ label: verb, detail: `${verb} ${selected} and release ${targets.length === 1 ? "its" : "their"} workers.` },
        { label: "Keep open", detail: "Leave the selected work as it is." }],
      recommendation: targets.every(row => row.ready) ? 1 : 2, meanwhile: "Nothing changes until you choose.",
    }, { kind: "home-quest-close", dropped, targets: targets.map(row => row.target) });
  }

  async function applyHomeClose(ask: StoredAsk, effect: Extract<AskEffect, { kind: "home-quest-close" }>) {
    const closed: string[] = [];
    const failures: string[] = [];
    const action = effect.dropped ? "Drop" : "Close";
    for (const target of effect.targets) {
      const questId = target.questId as QuestId;
      const name = readQuest(db, questId)?.name ?? questId;
      let reason: string;
      try {
        const result = await close(questId, target.claims, { source: "ask", askId: ask.id, revision: target.revision,
          plan: target.plan, dropped: effect.dropped, byHome: true });
        if (result) {
          closed.push(name);
          continue;
        }
        reason = "The decision is stale because the quest, its Keeper, or its evidence changed. Review it before asking again.";
      } catch (error) {
        if (db.prepare(`SELECT 1 FROM history WHERE quest_id = ? AND kind = 'quest-closed'
          AND json_extract(detail, '$.approval.askId') = ?`).get(questId, ask.id)) closed.push(name);
        reason = error instanceof Error ? error.message : String(error);
      }
      failures.push(`${action} did not finish for ${name}: ${reason}`);
    }
    return { closed, failures };
  }

  function saveEvidence(questId: QuestId, claims: CloseClaims) {
    db.transaction(() => {
      for (const { id, evidence } of claims.doneWhen) {
        if (setDoneWhenEvidence(db, questId, id, evidence)) {
          appendHistory(db, { questId, at: now(), kind: "done-when-evidence", detail: { id, evidence } });
        }
      }
    }).immediate();
  }

  async function applyQuestEffect(ask: StoredAsk) {
    const { effect, questId } = ask;
    if (effect?.kind === "outpost-charter") {
      const config = await settings();
      return db.transaction(() => {
        const quest = readQuest(db, questId);
        const plan = readPlan(db, questId);
        if (quest?.kind !== "outpost" || quest.state !== "open" || plan.changeCount !== effect.basedOn ||
            readSlot(db, questId)?.revision !== effect.revision || ask.answer?.by !== "user" || ask.answer.option !== 1) return false;
        const charter = parseCharter(JSON.parse(effect.charter), config.outpostCharterBytes);
        checkCharterProbes(db, charter, config);
        saveCharter(questId, ask.threadId, charter, plan, config, ask.id);
        return true;
      }).immediate();
    }
    if (effect?.kind !== "quest-close" && effect?.kind !== "auto-close" && effect?.kind !== "auto-close-criteria") return false;
    if (readQuest(db, questId)?.state !== "open" || readSlot(db, questId)?.revision !== effect.revision ||
      db.prepare("SELECT 1 FROM history WHERE quest_id = ? AND kind = 'quest-closed' AND at >= ?").get(questId, ask.createdAt)) return false;
    if (effect.kind === "auto-close") {
      if (readAutoClose(questId) !== effect.before || effect.condition &&
        JSON.stringify(effect.doneWhen) !== JSON.stringify(readPlan(db, questId).doneWhen)) return false;
      configureAutoClose(questId, effect.condition, `confirmed on ask ${ask.id}`);
      return true;
    }
    if (effect.kind === "auto-close-criteria") {
      const limits = await settings();
      return db.transaction(() => {
        const previous = readPlan(db, questId);
        if (readAutoClose(questId) !== effect.condition || previous.changeCount !== effect.change.basedOn) return false;
        applyPlan(questId, ask.threadId, effect.change, changePlan(previous, effect.change, limits.planNotesBytes));
        return true;
      }).immediate();
    }
    const result = await close(questId, effect.claims, { source: "ask", askId: ask.id, revision: effect.revision,
      plan: effect.plan, dropped: effect.dropped });
    return !!result;
  }

  async function sweepAutoClose(signal: AbortSignal) {
    const rows = db.prepare<[], QuestId>("SELECT quest_id FROM quests WHERE state = 'open' AND auto_close IS NOT NULL").pluck().all();
    for (const questId of rows) {
      if (signal.aborted) return;
      if (deliveryHeld(db, questId) || readOpenAsks(db, questId).some(ask => ask.effect?.kind === "quest-close")) continue;
      const evidence = doneWhenProgress(db, questId);
      if (!evidence.length || !evidence.every(row => row.backing)) continue;
      await close(questId, { summary: "Every done-when item has verified evidence.", notDone: "None in the done-when list.",
        doneWhen: evidence.map(({ id, backing }) => ({ id, evidence: backing!.id })) },
        { source: "auto-close", revision: readSlot(db, questId)!.revision, plan: readPlan(db, questId).changeCount });
    }
  }

  async function close(questId: QuestId, input: CloseInput, approval: { source: "user" } | {
    source: "ask" | "auto-close"; revision: number; plan: number; askId?: string; dropped?: boolean; byHome?: boolean;
  }) {
    const current = requireQuest(questId);
    const byHome = approval.source === "ask" && approval.byHome === true;
    if (byHome && current.state === "closed" && !db.prepare(`SELECT 1 FROM history WHERE quest_id = ? AND kind = 'quest-closed'
      AND json_extract(detail, '$.approval.askId') = ?`).get(questId, approval.askId)) return;
    const placed = await workerLifecycle.checkPlacedQuest(questId);
    if (current.kind === "quest" && current.state === "closed") {
      await workerLifecycle.releaseQuest(questId);
      return { questId, state: current.state };
    }
    const limits = await settings();
    if (approval.source === "auto-close") {
      if (readSlot(db, questId)?.revision !== approval.revision || readPlan(db, questId).changeCount !== approval.plan) return;
      const { evidence } = checkedClose(questId, input, limits);
      if (!evidence.length || !(await completionEvidence(questId, evidence, true)).every(evidenceIsCurrent)) return;
    }
    const closing = db.transaction(() => {
      workerLifecycle.checkNewPlacedWorker(questId, placed);
      const quest = requireQuest(questId);
      const state = transitionQuest(quest.kind, quest.state, "close");
      if (quest.state === state) return byHome ? undefined : { result: { questId, state }, openAsks: [], workers: [], closed: false, summary: "" };
      if (approval.source !== "user" && (readSlot(db, questId)?.revision !== approval.revision ||
        (approval.source === "ask" && !db.prepare(`SELECT 1 FROM asks a WHERE a.id = ?
          AND NOT EXISTS (SELECT 1 FROM history h WHERE h.quest_id = ? AND h.kind = 'quest-closed' AND h.at >= a.created_at)`).get(approval.askId, questId)) ||
        readPlan(db, questId).changeCount !== approval.plan)) return;
      const dropped = "dropped" in input || (approval.source === "ask" && approval.dropped === true);
      const { claims } = checkedClose(questId, input, limits);
      if (approval.source !== "user" && JSON.stringify(claims) !== JSON.stringify(input)) return;
      if (approval.source === "auto-close" && (!readAutoClose(questId) || deliveryHeld(db, questId))) return;
      if (!dropped) saveEvidence(questId, claims);
      const at = now();
      const openAsks = readOpenAsks(db, questId);
      for (const ask of openAsks) {
        if (!ask.heldActId) withdrawAsk(db, ask, dropped ? "The quest was dropped" : "The quest closed", at);
      }
      cancelWakes(db, { questId }, "quest closed", at);
      // The running close effect is settled separately once the close returns.
      const closingEffect = approval.source === "ask" ? `ask-effect:${approval.askId}` : "";
      db.prepare("UPDATE outbox SET state = 'cancelled' WHERE quest_id = ? AND state IN ('held', 'pending') AND id <> ?")
        .run(questId, closingEffect);
      const workers = db.prepare<[QuestId], ThreadId>("SELECT thread_id FROM workers WHERE quest_id = ? AND state <> 'released'").pluck().all(questId);
      for (const worker of workers) releaseWorker(db, questId, worker, at, { closing: true });
      db.prepare("UPDATE quests SET state = ?, auto_close = NULL WHERE quest_id = ?").run(state, questId);
      if (approval.source === "ask" && approval.askId && readAsk(db, approval.askId)?.questId === questId) {
        enqueueWake(db, { id: `close-result:${approval.askId}`, questId, kind: "decision-notice",
          event: `Tavern ${dropped ? "dropped" : "closed"} “${quest.title}” after the user answered your card. The quest history has the summary.` }, at);
      }
      appendHistory(db, { questId, at, kind: "quest-closed", detail: {
        claims, observed: observedCloseFacts(db, questId), approval, ...(dropped && { dropped }),
        ...(approval.source === "auto-close" && { reason: "all-done-when" }),
        ...(byHome && { reason: `${dropped ? "dropped" : "closed"} by the home Keeper at the user's answer` }),
      } });
      notifyOutpost(quest.outpostId, questId, quest.name, "closed", at);
      const home = readHome(db);
      if (home && !byHome) enqueueWake(db, { id: randomUUID(), questId: home.questId, kind: "quest-closed",
        event: `Quest ${questId} (${quest.title}) ${dropped ? "dropped" : "closed"}. ${claims.summary}` }, at);
      return { result: { questId, state }, openAsks, workers, closed: true, summary: claims.summary };
    }).immediate();
    if (!closing) return;
    const { result, openAsks, workers, closed, summary } = closing;
    const savingNote = closed && saveCloseNote ? Promise.resolve(saveCloseNote(questId, summary)).then(
      note => note && "warning" in note ? note.warning : undefined,
      error => `The quest closed but its close note could not be saved: ${String(error)}`,
    ).then(warning => {
      if (warning) bb.log.warn(`Tavern closed ${questId}: ${warning}`);
      return warning;
    }) : undefined;
    for (const ask of openAsks) askChanged?.(ask.id);
    await workerLifecycle.releaseQuest(questId, workers);
    if (closed) {
      const origin = approval.source === "ask" && approval.askId ? readAsk(db, approval.askId) : undefined;
      await ravens.result(questId, summary, origin?.threadId, origin?.createdAt, { askId: origin?.id });
    }
    const noteWarning = await savingNote;
    return noteWarning ? { ...result, noteWarning } : result;
  }

  async function retire(questId: QuestId) {
    if (requireQuest(questId).kind !== "outpost") throw new Error("Choose an outpost to retire.");
    const placed = await workerLifecycle.checkPlacedQuest(questId);
    const retired = db.transaction(() => {
      workerLifecycle.checkNewPlacedWorker(questId, placed);
      const at = now();
      if (!db.prepare("UPDATE quests SET retired_at = ? WHERE quest_id = ? AND retired_at IS NULL").run(at, questId).changes) return;
      const keeper = readSlot(db, questId)!;
      const openAsks = readOpenAsks(db, questId);
      for (const ask of openAsks) if (!ask.heldActId) withdrawAsk(db, ask, "The outpost retired", at);
      voidKeeperGrants(db, keeper.threadId, at);
      cancelWakes(db, { questId }, "outpost retired", at);
      const failedAsks = db.prepare<[QuestId], string>(
        "SELECT payload FROM outbox WHERE quest_id = ? AND kind = 'ask-effect' AND state = 'pending'",
      ).pluck().all(questId).filter(id => {
        const ask = readAsk(db, id);
        return ask && failAskEffect(db, ask, "The outpost retired before the decision could apply.", at);
      });
      db.prepare("UPDATE outbox SET state = 'cancelled' WHERE quest_id = ? AND state IN ('held', 'pending')").run(questId);
      const workers = db.prepare<[QuestId], ThreadId>("SELECT thread_id FROM workers WHERE quest_id = ? AND state <> 'released'").pluck().all(questId);
      for (const threadId of workers) releaseWorker(db, questId, threadId, at, { closing: true });
      appendHistory(db, { questId, at, kind: "outpost-retired", detail: { threadId: keeper.threadId, workers } });
      return { keeper, workers, openAsks, failedAsks };
    }).immediate();
    if (retired) {
      for (const id of [...retired.openAsks.map(ask => ask.id), ...retired.failedAsks]) askChanged?.(id);
      const threadId = retired.keeper.threadId;
      try { await bb.sdk.threads.stop({ threadId }); }
      catch (error) { bb.log.warn(`Tavern retired the outpost but could not stop ${threadId}: ${String(error)}`); }
    }
    await workerLifecycle.releaseQuest(questId, retired?.workers);
    return { questId, state: "closed" as const };
  }

  type Thread = Pick<Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>, "archivedAt" | "deletedAt" | "runtime" | "updatedAt">;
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

  const lastClose = db.prepare<[QuestId], number>(`SELECT COALESCE(json_extract(detail, '$.dropped'), 0) FROM history
    WHERE quest_id = ? AND kind = 'quest-closed' ORDER BY id DESC LIMIT 1`).pluck();

  const lastActivity = db.prepare<[QuestId], { at: number; kind: string; worker: string | null }>(`
    SELECT h.at, h.kind, w.name AS worker FROM history h LEFT JOIN reports r ON r.history_id = h.id
    LEFT JOIN workers w ON h.kind = 'worker-report' AND w.thread_id = COALESCE(r.thread_id, json_extract(h.detail, '$.threadId')) AND w.quest_id = h.quest_id
    WHERE h.quest_id = ? AND h.kind <> 'standing-changed' ORDER BY h.id DESC LIMIT 1
  `);
  const failed = db.prepare<[ThreadId], { category: string | null }>(`
    SELECT category FROM thread_failures WHERE thread_id = ? AND final = 1
  `);

  async function standingFor(id: QuestId, threads?: ReadonlyMap<ThreadId, Thread>) {
    let keeper = readSlot(db, id)!;
    let thread = requireQuest(id).state === "open" ? threads?.get(keeper.threadId) ?? await keeperThread(keeper.threadId) : undefined;
    let current = readSlot(db, id)!;
    // A handoff may finish while bb looks up the old thread.
    while (keeper.threadId !== current.threadId) {
      keeper = current;
      thread = await keeperThread(keeper.threadId);
      current = readSlot(db, id)!;
    }
    const { blockedMinutes, standingReasonBytes } = settings();
    const quest = requireQuest(id);
    const closed = quest.state === "closed";
    const display = thread?.runtime.displayStatus;
    const entries = journal.read(keeper.threadId);
    const steps = progress(entries);
    const blocked = entries.find(({ status }) => status === "blocked");
    const plan = readPlan(db, id);
    const openStepCount = steps.total - steps.done;
    const { count, oldestAt } = oldestOpenAsk(db, id);
    const archived = !closed && !!thread && thread.deletedAt === null && thread.archivedAt !== null;
    const unavailable = !thread || thread.deletedAt !== null;
    const failure = !closed && failed.get(keeper.threadId);
    const history = lastActivity.get(id);
    const at = now();
    const recent = history && at - history.at < QUIET_MINUTES * 60_000;
    const activity = !recent ? undefined : history.kind === "worker-report" ? `${history.worker ?? "A worker"} reported`
      : history.kind === "forge-event" || history.kind === "work-state" || history.kind === "work-unblocked" ? "A pull request or deploy was updated"
      : history.kind === "quest-resumed" ? "You resumed the quest" : history.kind === "keeper-replaced" ? "A new Keeper took over"
      : history.kind === "ask-answered" ? "An ask was answered" : undefined;
    const allPaused = !!readGlobalPause(db);
    const questPaused = !!readQuestHold(db, id);
    const facts = projectStanding({
      quest, closed, dropped: closed && !!lastClose.get(id), liveness: archived ? "Archived" : undefined,
      paused: allPaused || questPaused, allPaused: allPaused && !questPaused, openAsks: count,
      keeperName: keeper.name, keeperFailed: !closed && (unavailable || archived || !!failure),
      failure: unavailable ? "unavailable" : failure ? turnFailureReason(failure.category) : undefined,
      keeperActive: display === "active" || display === "starting" || display === "provisioning",
      keeperIdle: display === "idle",
      blockedSteps: steps.blocked, blockedStep: blocked && {
        text: blocked.text, notes: blocked.notes.split("\n").filter(line => line.startsWith("Blocked: ")).at(-1)?.slice("Blocked: ".length) ?? "",
      },
      openSteps: openStepCount > 0 || plan.doneWhen.length > 0 || plan.deliverables.some(({ state }) => state === "claimed"),
      openStepCount: openStepCount || undefined,
      lastActivityAt: Math.max(history?.at ?? 0, thread?.updatedAt ?? 0), activity, now: at, blockedMinutes,
      reasonBytes: standingReasonBytes, ...(!closed && standingWork(db, id)),
    });
    const liveness = facts.keeperFailed ? archived ? "Archived" as const : "Failed" as const : closed ? "Closed" as const : display === "stopping" ? "Stopping" as const
      : facts.paused ? "Held" as const : facts.keeperActive ? "Working" as const : display === "pending" ? "Waiting" as const : "Idle" as const;
    const saved = readRecordedStanding(db, id);
    const changedAt = saved?.state === facts.state ? saved.changedAt : null;
    const update = facts.closed ? undefined : latestStatus(db, id, keeper.threadId);
    return { quest, keeper, ...facts, changedAt, blockedMinutes, oldestAt, liveness, keeperUpdatedAt: thread?.updatedAt ?? null,
      ...(update && { update }) };
  }

  // RPC results carry no undefined values: a quest without a twin has no field.
  const twinOf = (id: QuestId) => { const twin = questTwin(db, id); return twin === undefined ? {} : { twin }; };
  async function standing(questId?: QuestId, page?: { offset: number; size: number }) {
    const rows = questId ? [requireQuest(questId)] : listQuests(db);
    const selected = page ? rows.filter(({ kind }) => kind !== "home").slice(page.offset, page.offset + page.size) : rows;
    return Promise.all(selected.map(async ({ questId: id }) => ({
      ...await standingFor(id), label: displayName(db, id) ?? requireQuest(id).name, ...twinOf(id),
    })));
  }

  async function sweepStanding(signal?: AbortSignal) {
    const targets = standingSweepTargets(db);
    const batchSize = 200; // The threads.list API accepts at most 200 IDs per call.
    for (let offset = 0; offset < targets.length && !signal?.aborted; offset += batchSize) {
      const batch = targets.slice(offset, offset + batchSize);
      const threadIds = batch.flatMap(({ threadId }) => threadId === null ? [] : [threadId]);
      const threads = threadIds.length ? await bb.sdk.threads.list({
        threadIds, includeHidden: true, limit: threadIds.length, signal,
      }) : [];
      const byId = new Map(threads.map(thread => [thread.id, thread]));
      const outcomes = await Promise.allSettled(batch.map(async ({ questId }) => {
        const row = await standingFor(questId, byId);
        if (!signal?.aborted) recordStanding(db, questId, row, now());
      }));
      const failed = outcomes.find(outcome => outcome.status === "rejected");
      if (failed) throw failed.reason;
    }
  }

  async function status(questId?: QuestId, page?: { offset: number; size: number }) {
    return (await standing(questId, page)).map(({ label, blockedMinutes, oldestAt, liveness, keeperUpdatedAt: _keeperUpdatedAt, update: _update, ...row }) =>
      row.state === "Dropped" || row.state === "Retired" ? { ...row, state: "Done" as const } : row);
  }

  async function completionProgress(questId: QuestId) {
    const view = questProgress(db, journal, questId);
    return requireQuest(questId).state === "open" ? { ...view, doneWhen: await completionEvidence(questId, view.doneWhen) } : view;
  }

  async function projectLedger(questId: QuestId, section: "work" | "progress" | "forge", offset: number, filters: WorkFilters) {
    const { ledgerPageBytes } = await settings();
    requireQuest(questId);
    const view = section === "progress" ? await completionProgress(questId) : undefined;
    const rows = view && ([
      ...view.doneWhen.map(row => ({ ...row, kind: "done-when" })),
      ...view.steps.map(row => ({ ...row, kind: "keeper-step" })),
      ...view.workers.map(row => ({ ...row, kind: "worker-progress" })),
    ]);
    for (let size = LEDGER_PAGE_SIZE; size >= 1; size--) {
      const page = rows ? { section, ...ledgerPage(rows.slice(offset, offset + size + 1), offset, size) } : workPage(size);
      function workPage(limit: number) {
        if (section === "forge" && filters.query) {
          const item = readWork(db, questId, filters.query);
          if (!item || filters.owner && filters.owner !== item.owner) throw new Error("Choose a work item ID you can read.");
          return readForgeEvents(db, questId, item.id, offset, limit);
        }
        const work = readWorkPage(db, questId, offset, filters, limit);
        return { ...work, items: work.items.map(item => ({ ...item, recipes: recipesFor?.(item) ?? [] })) };
      }
      const json = JSON.stringify(page);
      if (size === 1) requireBytes("Ledger row", json, ledgerPageBytes);
      if (Buffer.byteLength(json) <= ledgerPageBytes) return json;
    }
    throw new Error("No work page fits the ledger budget.");
  }

  async function ledger(threadId: ThreadId, section: LedgerSection | "standing" | "charter" | "work" | "progress" | "forge", offset: number, filters: WorkFilters & { kind?: string } = {}) {
    const owner = resolveThreadIdentity(db, threadId);
    const worker = owner && owner.job !== "keeper" && owner.job !== "descendant" && owner.state !== "fenced";
    if (section === "work" || section === "progress" || section === "forge") {
      if (worker && section === "progress") throw new Error("The quest progress view is for Keepers.");
      return projectLedger(worker ? owner.questId : keeperQuest(threadId), section, offset,
        worker ? { ...filters, owner: threadId } : filters);
    }
    const { ledgerPageBytes } = settings();
    if (section === "standing") {
      const { state, reason, changedAt } = await standingFor(keeperQuest(threadId));
      refuseFencedKeeper(db, threadId);
      const result = JSON.stringify({ section, state, reason, changedAt });
      requireBytes("Ledger page", result, ledgerPageBytes);
      return result;
    }
    if (owner?.job === "keeper" && owner.state === "fenced") refuseFencedKeeper(db, threadId);
    const page = owner && owner.job !== "keeper" && owner.job !== "descendant" && owner.state !== "fenced"
      ? readWorkerLedger(db, threadId, owner.questId, section, offset)
      : section === "history" ? readHistoryPage(db, keeperQuest(threadId), offset, LEDGER_PAGE_SIZE, filters.kind)
        : readLedger(db, keeperQuest(threadId), section, offset);
    const result = JSON.stringify(page);
    requireBytes("Ledger page", result, ledgerPageBytes);
    return result;
  }
  return { start, startManaged, draftKeeper, bindFirstTurn, adoptOnFirstMessage, keeperQuest, plan, editCharter, ledger, projectLedger, rename, retire, backfillMemberTitles: titles.backfill,
    requestClose, requestHomeClose, applyHomeClose, proposeAutoClose, configureAutoClose, applyQuestEffect, sweepAutoClose, completionProgress,
    close: async (questId: QuestId, claims: CloseClaims) => (await close(questId, claims, { source: "user" }))!,
    drop: async (questId: QuestId, reason: string) => (await close(questId, { dropped: reason }, { source: "user" }))!,
    status, standing, standingFor, sweepStanding,
    workerLifecycle, forgetKeeperReads: () => keeperReads.clear() };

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
  if (quest?.kind !== "quest" || quest.state !== "closed") return;
  const closedAt = db.prepare<[QuestId], number>(
    "SELECT at FROM history WHERE quest_id = ? AND kind = 'quest-closed' ORDER BY id DESC LIMIT 1",
  ).pluck().get(questId);
  if (closedAt !== undefined && messageAt < closedAt) return;
  db.transaction(() => {
    db.prepare("UPDATE quests SET state = ? WHERE quest_id = ?").run(transitionQuest(quest.kind, quest.state, "reopen"), questId);
    appendHistory(db, { questId, at, kind: "quest-reopened", detail: { threadId } });
  }).immediate();
}
