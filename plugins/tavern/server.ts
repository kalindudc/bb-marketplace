import {
  defineRpcContract, type BbPluginApi, type MessageDispatchHookContext, type MessageDispatchHookDecision,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Settings } from "./src/core/settings.ts";
import { join } from "node:path";
import { guardPolicy, guardPolicyKeys, writeGuardPolicy } from "./src/guard/policy-file.ts";
import { TAVERN, type PluginIdentity } from "./src/plugin-id.ts";
import { draftChoice, draftItem, QUEST_DRAFT_PROVIDER } from "./src/core/quest-draft.ts";
import { registerAgentConfiguration } from "./src/server/agents.ts";
import { JournalRefusal } from "./src/core/journal.ts";
import { observeJournal } from "./src/server/journal-events.ts";
import { journalTag, registerJournalRpc } from "./src/server/journal-rpc.ts";
import { createJournalStore } from "./src/store/journal.ts";
import { createHome } from "./src/server/home.ts";
import { createAsks } from "./src/server/asks.ts";
import { createForgeService } from "./src/server/forges/state.ts";
import { createForgePoller } from "./src/server/forges/poller.ts";
import { createRavens } from "./src/server/ravens/reader.ts";
import { ravenPins } from "./src/server/ravens/pins.ts";
import { registerTavernCli } from "./src/server/cli.ts";
import { createDispatchHandler, reopenOnTypedDispatch } from "./src/server/dispatch.ts";
import { observeAssistantText, observeCompactions, observeFailures, observeHomeQuestStarts } from "./src/server/events.ts";
import { createVerdicts } from "./src/server/verdicts.ts";
import { observeWorkerTurns, recoverWorkerIdle, sweepLongWorkers } from "./src/server/worker-events.ts";
import { workerInstructions } from "./src/server/worker-instructions.ts";
import { createWorkerLifecycle } from "./src/server/worker-hygiene.ts";
import { createWorkers } from "./src/server/workers.ts";
import { registerGuardEnv } from "./src/server/guard/env.ts";
import { createThreadAncestry, refuseFencedKeeper, resolveSetupIdentity, resolveThreadIdentity } from "./src/server/identity.ts";
import { createPauseControl } from "./src/server/guard/pause.ts";
import { createAuthority } from "./src/server/guard/route.ts";
import { createSettingsStore } from "./src/server/settings/store.ts";
import { registerSettingsRpc, settingsChanged } from "./src/server/settings/rpc.ts";
import { registerDecisionNotices } from "./src/server/decisions.ts";
import { pinnedProgramPaths, programKeys, reviewPrograms } from "./src/server/settings/programs.ts";
import { createQuestService } from "./src/server/quests.ts";
import { createKeeperReplacement } from "./src/server/replace.ts";
import { keeperInstructions } from "./src/server/keeper-instructions.ts";
import { registerKeeperDelegation } from "./src/server/keeper-delegation.ts";
import { createOutboxPacer, runOutbox, sweepOutbox, sweepStuckDeliveries } from "./src/server/outbox.ts";
import { createStandingAccess, liveStanding, standingForWorkerWake } from "./src/server/live-standing.ts";
import { ASKS_TAG, askTag, registerAskRpc, registerPauseRpc, registerQuestRpc, registerSetupRpc, registerHomeRpc, registerRavenRpc, registerStandingRpc, registerWorkGuardRpc } from "./src/server/rpc.ts";
import { authorityHandlers, authorityRpc, cardTag } from "./src/server/authority-rpc.ts";
import { registerTavernTools } from "./src/server/tools/registry.ts";
import { createStatusService } from "./src/server/status.ts";
import { approvedProbe, createProbes } from "./src/server/probes.ts";
import { createWakes, threadReadyForTick } from "./src/server/wakes.ts";
import { createSpend } from "./src/server/spend.ts";
import { createWork } from "./src/server/work.ts";
import { readHome, readQuest } from "./src/store/quests.ts";
import { readSlot } from "./src/store/slots.ts";
import { completionProofs } from "./src/store/progress.ts";
import { openDatabase } from "./src/store/db.ts";
import { observeHistory } from "./src/store/history.ts";
import { SURFACES_TAG } from "./src/core/surfaces-rpc.ts";
import { registerSurfacesRpc } from "./src/server/surfaces-rpc.ts";
import { registerThreadRpc } from "./src/server/thread-surfaces.ts";
import { observeReceiptTurns, recordReceipt } from "./src/server/receipts.ts";
import { transcriptTag } from "./src/core/thread-rpc.ts";
import { SETUP_TAG, setupHoldTag } from "./src/core/setup-rpc.ts";
import { mayNotify } from "./src/core/notifications.ts";
import { createSetup } from "./src/server/setup.ts";
import { deliverSetupAnswers } from "./src/server/setup-answers.ts";
import { classifyDispatch } from "./src/server/provenance.ts";
import { createSetupHolds } from "./src/server/guard/setup-holds.ts";
import { notesTag } from "./src/core/notes.ts";
import { createNotes } from "./src/server/notes.ts";
import { registerNotesRpc } from "./src/server/notes-rpc.ts";
import { notesCommand } from "./src/server/settings/notes-command.ts";

const rpc = defineRpcContract({
  status: { input: z.null(), output: z.object({ pluginId: z.string(), ready: z.literal(true) }) },
});

export function registerTavern(
  bb: BbPluginApi,
  identity: PluginIdentity,
  probe?: (context: MessageDispatchHookContext) => MessageDispatchHookDecision | undefined,
  labEnv?: Parameters<typeof registerGuardEnv>[3],
): ReturnType<typeof openDatabase> {
  if (bb.pluginId !== identity.pluginId) {
    throw new Error(`Tavern expected ${identity.pluginId}, but BB loaded ${bb.pluginId}`);
  }
  const db = openDatabase(bb.storage);
  const dataDir = join(bb.server.experimental_dataDir, "plugins", identity.pluginId);
  const warn = (message: string) => bb.log.warn(message);
  function notify(threadId: string | undefined, body: string, title = "Tavern needs your approval", kind: "ask" | "failure" = "ask") {
    if (!mayNotify(settings.read(), kind, new Date())) return;
    void Promise.resolve().then(() => bb.sdk.plugins.callRpc({
      pluginId: "push-notifications", method: "notifications.send",
      input: { title, body, ...(threadId && { threadId }) },
      outputSchema: z.object({ ok: z.literal(true), channels: z.array(z.enum(["web", "desktop", "mobile"])) }),
    })).then(({ channels }) => {
      if (!channels.length) warn(`No notification channel reached for the Tavern card in ${threadId}.`);
    }).catch(() => warn(`Could not notify about the Tavern card in ${threadId}.`));
  }
  const setup = createSetup(bb, db, (): Readonly<Settings> => settings.read());
  const setupHolds = createSetupHolds(db, dataDir, {
    warn, opened: threadId => notify(threadId, "Open the Tavern setup thread to review the held act."),
    changed: threadId => bb.rpc.experimental_invalidate([SETUP_TAG, setupHoldTag(threadId)]),
  });
  const pins = ravenPins(bb, db);
  const noteCommand = notesCommand(bb, db);
  const forges = createForgeService(bb, db);
  const probes = createProbes(bb, db, (): Readonly<Settings> => settings.read(), Date.now, identity);
  const review = reviewPrograms(bb, db, pins, forges, noteCommand);
  const settings = createSettingsStore(bb, db, threadId => settingsChanged(bb, threadId),
    threadId => notify(threadId, "Open this thread to review the settings change."), Date.now, {
      keys: programKeys,
      review,
      async prepare(changes, next, reviewed) {
        const prepared = await Promise.all([
          pins.prepare(changes, next, reviewed), forges.prepare(changes, next, reviewed), probes.prepare(changes, next, reviewed),
          noteCommand.prepare(changes, next, reviewed),
        ]);
        return () => { for (const apply of prepared) apply?.(); };
      },
    },
    (changes, next) => {
      if (changes.some(({ key }) => [...guardPolicyKeys, ...programKeys].some(policyKey => policyKey === key))) {
        writeGuardPolicy(dataDir, next, pinnedProgramPaths(db));
      }
      if (changes.some(({ key }) => key === "spendCapPerQuestUsd")) spend.clearInheritedHolds();
      if (changes.some(({ key }) => key === "costSourcePlugin")) invalidateSurfaces();
      if (changes.some(({ key }) => key === "notesCommand")) queueMicrotask(() => bb.rpc.experimental_invalidate(["notes-settings"]));
    });
  writeGuardPolicy(dataDir, settings.read(), pinnedProgramPaths(db));
  const decisionNotices = registerDecisionNotices(bb, db, settings.read);
  registerSettingsRpc(bb, settings, decisionNotices);
  registerSetupRpc(bb, setup, setupHolds, decisionNotices);
  const readSettings = async () => settings.read();
  const ancestry = createThreadAncestry(bb, db);
  const standingAccess = createStandingAccess(bb.storage.kv);
  const prepareGuard = registerGuardEnv(bb, db, identity, labEnv, settings.read, ancestry.resolve, standingAccess.token);
  let invalidating = false;
  let stopped = false;
  const invalidateSurfaces = () => {
    if (invalidating || stopped) return;
    invalidating = true;
    // History and journal callbacks can run inside a transaction.
    queueMicrotask(() => {
      invalidating = false;
      if (!stopped) bb.rpc.experimental_invalidate([SURFACES_TAG]);
    });
  };
  bb.onDispose(() => { stopped = true; });
  observeHistory(db, invalidateSurfaces);
  const pause = createPauseControl(bb, db, dataDir, () => settings.read().pauseStopTimeoutMs, () => { probes.stopHeld(); invalidateSurfaces(); });
  const journal = createJournalStore(db, (threadId) => {
    bb.rpc.experimental_invalidate([journalTag(threadId)]);
    if (resolveThreadIdentity(db, threadId)) invalidateSurfaces();
  });
  const work = createWork(bb, db, journal, forges, settings.read, dataDir);
  registerWorkGuardRpc(bb, work, standingAccess, (threadId, receiptId, at) => {
    if (recordReceipt(db, { key: `own:${threadId}:${receiptId}`, threadId, at, label: "Recorded, not held: the quest's own PR" }))
      bb.rpc.experimental_invalidate([transcriptTag(threadId)]);
  });
  registerKeeperDelegation(bb, db, standingAccess, identity);
  observeCompactions(bb, db);
  observeHomeQuestStarts(bb, db);
  const askChanged = (id: string) => bb.rpc.experimental_invalidate([ASKS_TAG, askTag(id)]);
  const asks = createAsks(db, askChanged, Date.now, () => settings.read().askTextBytes, () => settings.read().questionsPerAsk,
    path => approvedProbe(db, settings.read(), path));
  const spend = createSpend(bb, db, settings.read, askChanged, invalidateSurfaces);
  const outboxPacer = createOutboxPacer();
  const ravens = createRavens(bb, db, identity, asks, pins, dataDir, settings.read, Date.now, Math.random, outboxPacer.wakeAt, {
    changed: invalidateSurfaces, failed: (threadId, body) => notify(threadId, body, "Tavern could not reply in Slack", "failure"),
  });
  const notes = createNotes(bb, db, dataDir, settings.read, noteCommand, questId => bb.rpc.experimental_invalidate([notesTag(questId)]));
  registerNotesRpc(bb, notes);
  const workerLifecycle = createWorkerLifecycle(bb, db, settings.read, Date.now,
    (threadId, message) => notify(threadId, message, "Tavern kept a worker", "failure"), invalidateSurfaces, spend.workerCost);
  const quests = createQuestService(bb, db, identity, journal, settings.read, ravens, Date.now, askChanged, asks, work.recipes, notes.saveClose, workerLifecycle, forges);
  const standing = liveStanding(db, journal, identity, dataDir, quests.standingFor);
  const workerStanding = standingForWorkerWake(bb, db, standing);
  registerStandingRpc(bb, standing, standingAccess);
  for (const event of ["thread.active", "thread.idle", "thread.failed", "thread.archived", "thread.unarchived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => {
      if (resolveThreadIdentity(db, thread.id)?.job === "keeper") {
        quests.forgetKeeperReads();
        invalidateSurfaces();
      }
    });
  }
  const replacement = createKeeperReplacement(bb, db, identity, journal, readSettings);
  const home = createHome(bb, db, identity, quests, asks, replacement, ravens, settings.read,
    threadId => notify(threadId, "Replace it to pick up its notes and waiting work.", "Tavern home Keeper failed", "failure"));
  registerRavenRpc(bb, ravens);
  bb.background.service("ravens", { start: signal => runOutbox(() => ravens.poll(signal), signal) });
  const readyForTick = threadReadyForTick(bb);
  const wakes = createWakes(db, settings.read, readyForTick, Date.now, probes, warn);
  const forgePoller = createForgePoller(db, forges, settings.read);
  bb.background.service("forge-events", { start: signal => runOutbox(async () => {
    try { await forgePoller.poll(signal); } catch (error) {
      if (!signal.aborted) warn(`Tavern could not poll forges (${(error as Error)?.name ?? "error"})`);
    }
  }, signal) });
  registerTavernCli(bb, db, identity, pause, journal, quests, asks, replacement, settings, home, ravens, forges, wakes, forgePoller, spend, setup, review);
  registerHomeRpc(bb, home);
  bb.ui.registerMentionProvider({
    id: QUEST_DRAFT_PROVIDER, label: "Tavern", triggers: ["!"],
    search({ query, threadId }) {
      if (threadId) return [];
      const homeQuest = readHome(db);
      const holder = homeQuest && readSlot(db, homeQuest.questId);
      return [
        { id: draftItem({ mode: "quest", seed: Math.floor(Math.random() * 2 ** 32) }), title: "New quest", icon: `${identity.pluginId}/keeper` },
        { id: draftItem({ mode: "home" }), title: `Tell ${holder?.name ?? "the home Keeper"}`, icon: `${identity.pluginId}/home-keeper` },
      ].filter(item => item.title.toLowerCase().includes(query.trim().toLowerCase()));
    },
    resolve(itemId) {
      const choice = draftChoice(`${QUEST_DRAFT_PROVIDER}:${itemId}`);
      return { context: choice?.mode === "quest" ? "Tavern starts a quest from this goal."
        : "This draft carries a Tavern start choice. Follow the goal text, not the pill." };
    },
  });
  const workers = createWorkers(bb, db, identity, quests, readSettings, createVerdicts(bb, db, journal), Date.now, spend);
  registerJournalRpc(bb, journal);
  observeJournal(bb, journal);
  registerPauseRpc(bb, pause);
  registerQuestRpc(bb, quests, replacement, spend, questId => completionProofs(db, questId));
  const authority = createAuthority({
    db, dataDir, identity, warn, askChanged, policy: () => guardPolicy(settings.read()),
    alwaysAsk: () => settings.read().alwaysAsk, changed: (threadId) => bb.rpc.experimental_invalidate([cardTag(threadId)]),
    receiptChanged: threadId => bb.rpc.experimental_invalidate([transcriptTag(threadId)]),
    opened: (threadId, rollback) => notify(threadId, rollback ? "Open this thread to review the production rollback and its undo." : "Open this thread to check the held act."),
  });
  registerAskRpc(bb, asks, authority, view => forges.showCheck(view, settings.read));
  registerSurfacesRpc(bb, db, quests, asks, settings, journal, home, spend);
  registerThreadRpc(bb, db, quests, asks, settings, journal, spend);
  observeReceiptTurns(bb, db);
  const statusUpdates = createStatusService(bb, db, settings.read, (threadId, step) => {
    const owner = resolveThreadIdentity(db, threadId);
    const keeper = owner && readSlot(db, owner.questId);
    return !!keeper && journal.read(keeper.threadId).some(row => row.id === step);
  }, ravens.prepareStatus, Date.now, `${identity.toolPrefix}status`);
  const registry = registerTavernTools(identity, bb.agents, authority, {
    store: journal,
    questOf: (threadId) => resolveThreadIdentity(db, threadId)?.questId,
    async ownerIdleSince(owner) {
      try {
        const thread = await bb.sdk.threads.get({ threadId: owner });
        if (thread.archivedAt !== null || thread.deletedAt !== null) throw new JournalRefusal("Choose an unarchived owner thread.");
        return thread.status === "idle" ? thread.updatedAt : undefined;
      } catch (error) {
        if (error instanceof Error && "status" in error && (error.status === 404 || error.status === 410)) {
          throw new JournalRefusal("Owner thread not found. Use the worker's thread id.");
        }
        throw error;
      }
    },
  }, quests, asks, workers, (threadId) => refuseFencedKeeper(db, threadId), home, ravens, wakes, work, db, notes, statusUpdates);
  const instructions = keeperInstructions(identity, import.meta.url);
  const homeInstructions = keeperInstructions(identity, import.meta.url, "home");
  const outpostInstructions = keeperInstructions(identity, import.meta.url, "outpost");
  registerAgentConfiguration(bb, identity, registry, (threadId) => resolveThreadIdentity(db, threadId),
    (questId) => instructions(questId, settings.read().houseRules), workerInstructions(identity, import.meta.url),
    (questId) => readQuest(db, questId)?.state === "open" ? readSlot(db, questId)?.threadId : undefined,
    (questId) => homeInstructions(questId, settings.read().houseRules), threadId => resolveSetupIdentity(db, threadId),
    (questId) => outpostInstructions(questId, settings.read().houseRules));
  const lastAssistantText = observeAssistantText(bb, db);
  const dispatch = createDispatchHandler(
    db, lastAssistantText, Date.now, (error) => bb.log.error(`Tavern could not record dispatch provenance: ${String(error)}`),
    pause, authority.reply, asks.reply,
  );
  for (const event of ["thread.created", "experimental_thread.parentChanged"] as const) {
    bb.events.on(event, ({ thread }) => {
      ancestry.invalidate(thread.id);
      if (thread.parentThreadId) {
        void ancestry.resolve(thread.id, thread).then(owner => {
          if (owner) invalidateSurfaces();
        }).catch(() => warn(`Could not record Tavern ancestry for ${thread.id}.`));
      }
    });
  }
  bb.experimental_hooks.on("message.dispatch", async (context) => {
    try {
      return await decide(context);
    } catch (error) {
      bb.log.error(`Tavern dispatch hook failed: ${String(error)}`);
      // Leave unrelated threads alone, but don't let an attempted Tavern start run unguarded.
      let managed = false;
      try { managed = !!(resolveThreadIdentity(db, context.thread.id) || resolveSetupIdentity(db, context.thread.id)); } catch { /* unknown counts as unmanaged */ }
      if (managed || context.thread.originPluginId === identity.pluginId || context.experimental_submission?.pluginId === identity.pluginId) throw error;
      return { action: "proceed" as const };
    }
  });
  async function decideSetup(context: MessageDispatchHookContext): Promise<MessageDispatchHookDecision> {
    const gate = pause.wait(context) ?? await prepareGuard(context);
    if (gate && gate.action !== "proceed") return gate;
    const at = Date.now();
    for (const row of classifyDispatch(context)) if (row.kind === "typed") asks.reply(context.thread.id, row.text, row.at ?? at);
    return gate ?? { action: "proceed" };
  }
  async function decide(context: MessageDispatchHookContext): Promise<MessageDispatchHookDecision> {
    if (setup.bind(context) || resolveSetupIdentity(db, context.thread.id)) return decideSetup(context);
    const handoff = replacement.wait(context);
    if (handoff) return handoff;
    const workerDecision = await workers.bindFirstTurn(context);
    if (workerDecision) return workerDecision;
    if (context.thread.parentThreadId) {
      await ancestry.resolve(context.thread.id, context.thread);
      if (resolveSetupIdentity(db, context.thread.id)) return decideSetup(context);
    }
    const refused = await quests.bindFirstTurn(context);
    if (refused) return refused;
    await quests.adoptOnFirstMessage(context);
    const decision = dispatch(context);
    if (decision.action === "wait" && pause.wait(context)) {
      await pause.typedResume(context);
      const afterResume = dispatch(context);
      if (afterResume.action !== "proceed") return afterResume;
    } else if (decision.action !== "proceed") {
      return decision;
    }
    const proof = probe?.(context);
    if (proof) return proof;
    const guard = await prepareGuard(context);
    const hold = pause.wait(context) ?? guard;
    if (hold) return hold;
    reopenOnTypedDispatch(db, context, Date.now);
    return { action: "proceed" };
  }
  const reconcileFailures = observeFailures(bb, db);
  observeWorkerTurns(bb, db);
  bb.events.on("thread.archived", ({ thread }) => workerLifecycle.observeArchive(thread.id).catch(error => {
    bb.log.warn(`Tavern could not save the archived worker's record: ${String(error)}`);
  }));
  bb.background.service("member-titles", { start: signal => quests.backfillMemberTitles(signal) });
  bb.background.service("outbox", {
    async start(signal) {
      try { await statusUpdates.recover(signal); }
      catch { if (!signal.aborted) warn("Tavern could not recover running turns for status updates."); }
      try { await recoverWorkerIdle(bb, db, Date.now(), signal); }
      catch (error) { warn(`Tavern could not recover idle workers (${(error as Error)?.name ?? "error"})`); }
      const get = (input: Parameters<typeof bb.sdk.threads.get>[0]) => bb.sdk.threads.get(input);
      const retryCeilingMs = () => settings.read().deliveryRetryCeilingMinutes * 60_000;
      try { await sweepStuckDeliveries(db, get, Date.now(), retryCeilingMs(), signal, warn); }
      catch (error) { warn(`Tavern could not recover old deliveries (${(error as Error)?.name ?? "error"})`); }
      return runOutbox(async () => {
          const steps = [
          ["pause", () => pause.sweep(signal)],
          ["keeper handoff", () => replacement.sweep(signal)],
          ["authority", authority.sweep],
          ["setup holds", setupHolds.sweep],
          ["ask defaults", asks.sweepDefaults],
          ["setup answers", () => deliverSetupAnswers(db, bb.sdk.threads.send, signal)],
          ["failures", () => reconcileFailures(signal)],
          ["home health", home.sweepHealth],
          ["ask effects", () => home.sweepEffects(signal)],
          ["auto-close", () => quests.sweepAutoClose(signal)],
          ["workers", () => sweepLongWorkers(bb, db, settings.read().workerLongMinutes * 60_000, Date.now(), signal)],
          ["spend", () => spend.sweep(signal)],
          ["wakes", () => wakes.sweep(signal)],
          ["worker cleanup", () => workerLifecycle.sweep(signal)],
          ["standing", () => quests.sweepStanding(signal)],
          ["status updates", () => statusUpdates.sweep(signal)],
          ["outbox", () => sweepOutbox(db, (input) => bb.sdk.threads.send(input), identity, Date.now, signal, warn,
            settings.read().wakeBytes, threadId => home.isCurrent(threadId) && home.failed(threadId), workerStanding, readyForTick,
            { get, retryCeilingMs: retryCeilingMs(), receiptChanged: threadId => bb.rpc.experimental_invalidate([transcriptTag(threadId)]) })],
        ] as const;
        for (const [name, work] of steps) {
          if (signal.aborted) return;
          try { await work(); } catch (error) {
            warn(`Tavern could not sweep ${name} (${(error as Error)?.name ?? "error"})`);
          }
        }
      }, signal, outboxPacer);
    },
  });
  bb.rpc.register(rpc, {
    status: () => ({ pluginId: identity.pluginId, ready: true as const }),
  });
  bb.rpc.register(authorityRpc, authorityHandlers(authority));
  return db;
}

export default function tavern(bb: BbPluginApi): void {
  registerTavern(bb, TAVERN);
}
