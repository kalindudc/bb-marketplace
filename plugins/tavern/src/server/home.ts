import { randomUUID } from "node:crypto";
import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { wakeEventBytes } from "../agents/wake.ts";
import { parseCharterText } from "../core/charter.ts";
import { deriveQuestName } from "../core/quest-name.ts";
import { ravenOutpostLookup } from "../store/probes.ts";
import { checkCharterProbes } from "./probes.ts";
import type { AskEffect } from "../core/ask.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { ledgerPage, LEDGER_PAGE_SIZE, type HomeLedgerSection } from "../core/ledger.ts";
import type { Settings } from "../core/settings.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import { failAskEffect, readAsk } from "../store/asks.ts";
import type { Database } from "../store/db.ts";
import { appendHistory, readHistoryPage } from "../store/history.ts";
import { readLedger, standingDetail } from "../store/ledger.ts";
import { isEnded } from "../core/standing.ts";
import { dueDeliveries, enqueueWake, readDelivery } from "../store/outbox.ts";
import { deliveryHeld } from "../store/pause.ts";
import { questProject, readHome, readQuest } from "../store/quests.ts";
import { readSlot } from "../store/slots.ts";
import { readSpendHold } from "../store/spend.ts";
import { pendingRavens } from "../store/ravens.ts";
import type { Asks } from "./asks.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { requireBytes } from "./limit-settings.ts";
import { SWEEP_MS } from "./outbox.ts";
import type { Ravens } from "./ravens/reader.ts";
import { finalFailure, retiredThread, type QuestService } from "./quests.ts";
import type { KeeperReplacement } from "./replace.ts";

export function createHome(
  bb: BbPluginApi, db: Database, identity: PluginIdentity, quests: QuestService, asks: Asks,
  replacement: KeeperReplacement, ravens: Pick<Ravens, "result">,
  settings: () => Readonly<Settings>, notify: (threadId: ThreadId) => void, now = Date.now,
) {
  let observed: { threadId: ThreadId; retired: boolean } | undefined;
  for (const event of ["thread.archived", "thread.deleted", "thread.unarchived"] as const) {
    bb.events.on(event, ({ thread }) => {
      const holder = resolveThreadIdentity(db, thread.id);
      if (holder?.job === "keeper" && holder.questKind === "home" && holder.state === "current") {
        observed = { threadId: thread.id, retired: event !== "thread.unarchived" };
      }
    });
  }

  function requireHome(threadId?: ThreadId) {
    const home = readHome(db);
    if (!home) throw new Error(`Start the home Keeper with bb ${identity.pluginId} home start --project <id>.`);
    if (threadId !== undefined && readSlot(db, home.questId)?.threadId !== threadId) {
      throw new Error("Only the current home Keeper can use this tool.");
    }
    return home;
  }

  const isCurrent = (threadId: ThreadId) => {
    const owner = resolveThreadIdentity(db, threadId);
    return owner?.job === "keeper" && owner.questKind === "home" && owner.state === "current";
  };

  async function threadRetired(threadId: ThreadId) {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return thread.archivedAt !== null || thread.deletedAt !== null;
    } catch (error) {
      if (!retiredThread(error)) throw error;
      return true;
    }
  }

  const failed = (threadId: ThreadId) => finalFailure(db, threadId) || !!(observed?.threadId === threadId && observed.retired);
  async function sweepHealth() {
    const home = readHome(db);
    const keeper = home && readSlot(db, home.questId);
    if (!keeper) return;
    if (observed?.threadId !== keeper.threadId) {
      const retired = await threadRetired(keeper.threadId);
      if (readSlot(db, keeper.questId)?.threadId !== keeper.threadId) return;
      if (observed?.threadId !== keeper.threadId) observed = { threadId: keeper.threadId, retired };
    }
    if (failed(keeper.threadId) && db.prepare("INSERT OR IGNORE INTO home_failure_notices (quest_id, thread_id) VALUES (?, ?)").run(keeper.questId, keeper.threadId).changes) {
      notify(keeper.threadId);
    }
  }

  async function status() {
    const home = readHome(db);
    if (!home) return null;
    const keeper = readSlot(db, home.questId)!;
    return { ...keeper, failed: failed(keeper.threadId) || await threadRetired(keeper.threadId) };
  }

  async function start(projectId: string) {
    const current = await status();
    if (current?.failed) {
      const quest = requireHome();
      const keeper = await replacement.replace(quest.questId, "Restarted the unavailable home Keeper",
        { expectedRevision: current.revision, projectId, fromClient: true });
      return { quest, keeper };
    }
    return quests.startManaged({ kind: "home", projectId,
      goal: "Lead the Tavern home. Wait for a goal, a Keeper update or an approval request before starting work." });
  }
  const replaceHome = (reason: string, expectedRevision?: number) =>
    replacement.replace(requireHome().questId, reason, { expectedRevision, fromClient: true });

  function propose(threadId: ThreadId, effect: AskEffect, question: string, why: string, label: string) {
    return asks.create(threadId, { question, why, options: [
      { label, detail: "Apply this proposal once." }, { label: "Decline", detail: "Keep Tavern as it is." },
    ], recommendation: 1, meanwhile: "Nothing changes before you choose." }, effect);
  }

  function startWork(threadId: ThreadId, input: { goal?: string; name?: string; charter?: string; projectId?: string; outpostId?: QuestId; ravenId?: string }) {
    const home = requireHome(threadId);
    if (input.goal && input.charter) throw new Error("Give a goal or a charter, not both.");
    if (!input.goal && !input.charter) throw new Error("Give a goal to start a quest or a charter to propose an outpost.");
    if (input.charter && input.outpostId) throw new Error("A proposed outpost can't take an outpostId.");
    if (input.charter && input.ravenId) throw new Error("A proposed outpost can't take a ravenId.");
    const projectId = input.projectId ?? questProject(db, home.questId);
    if (!projectId) throw new Error("Pass a bb project ID.");
    if (input.charter) {
      const config = settings();
      const charter = parseCharterText(input.charter, config.outpostCharterBytes);
      checkCharterProbes(db, charter, config);
      const name = input.name ?? deriveQuestName(charter.instructions.split("\n", 1)[0]);
      return propose(threadId, { kind: "open-outpost", name: input.name, projectId, charter: JSON.stringify(charter) },
        `Open the outpost “${name}”?`, charter.instructions, "Open it");
    }
    return quests.startManaged({ kind: "quest", goal: input.goal!, name: input.name, projectId, outpostId: input.outpostId,
      startedBy: threadId, ravenId: input.ravenId });
  }

  async function replaceWork(threadId: ThreadId, questId: QuestId, reason: string) {
    const home = requireHome(threadId);
    if (questId === home.questId) throw new Error("Only the user can replace the home Keeper.");
    const slot = readSlot(db, questId);
    if (!slot || readQuest(db, questId)?.state !== "open") throw new Error("Choose an open quest or outpost.");
    const unavailable = finalFailure(db, slot.threadId) || await threadRetired(slot.threadId);
    requireHome(threadId);
    if (readSlot(db, questId)?.revision !== slot.revision || readQuest(db, questId)?.state !== "open") {
      throw new Error("The quest or its Keeper changed. Read the current standing.");
    }
    replacement.requireSpendAvailable(questId);
    const requested = db.prepare<[QuestId], number>("SELECT replace_requested FROM slots WHERE quest_id = ?").pluck().get(questId);
    if (unavailable || requested) return replacement.replace(questId, reason, { expectedRevision: slot.revision, requestedBy: threadId });
    return propose(threadId, { kind: "replace-keeper", questId, reason, revision: slot.revision },
      `Replace ${slot.name}, Keeper of ${questId}?`, reason, "Replace Keeper");
  }

  async function tell(threadId: ThreadId, message: string, destination: QuestId | "home", replaceMe = false) {
    const from = db.transaction(() => {
      const from = quests.keeperQuest(threadId);
      const sender = readQuest(db, from);
      const to = destination === "home" ? requireHome().questId : destination;
      const target = readQuest(db, to);
      const allowed = destination === "home" ? sender?.kind !== "home"
        : !replaceMe && target?.kind !== "home" && (sender?.kind === "home" || sender?.kind === "outpost" && target?.outpostId === from);
      if (!allowed) throw new Error("Keepers can tell home. Home can tell any quest; an outpost can tell its linked quests.");
      if (target?.state !== "open" || sender?.state !== "open") throw new Error("Choose an open quest.");
      const event = `Keeper of ${from}${replaceMe ? " requests replacement and" : ""} says: ${message}`;
      requireBytes("Keeper tell", event, wakeEventBytes(identity, to, settings().wakeBytes));
      const at = now();
      const id = randomUUID();
      if (replaceMe) db.prepare("UPDATE slots SET replace_requested = 1 WHERE quest_id = ?").run(from);
      appendHistory(db, { questId: from, at, kind: replaceMe ? "keeper-requests-replacement" : "keeper-tell", detail: { id, threadId, to, message } });
      enqueueWake(db, { id, questId: to, kind: "tell", event }, at);
      return from;
    }).immediate();
    if (destination === "home" && !replaceMe) await ravens.result(from, message, threadId);
    return "Message queued.";
  }

  async function ledger(threadId: ThreadId, section: HomeLedgerSection, offset: number, target?: QuestId, kind?: string) {
    const home = requireHome(threadId);
    const questId = target ?? home.questId;
    const quest = readQuest(db, questId);
    if (!quest) throw new Error("Quest not found.");
    let page;
    if (section === "standing" && !target) {
      const at = now();
      const rows = await quests.standing(undefined, { offset, size: LEDGER_PAGE_SIZE + 1 });
      page = ledgerPage(rows.map(({ quest, keeper, state, reason, changedAt, keeperFailed, openAsks }) => {
        const detail = standingDetail(db, quest.questId, at);
        const whoseMove = isEnded(state) ? null : openAsks ? "user" : keeperFailed ? "home" : "keeper";
        return { questId: quest.questId, kind: quest.kind, title: quest.title, outpostId: quest.outpostId,
          keeper: keeper.threadId, keeperName: keeper.name, state, reason, changedAt, whoseMove, openAsks, ...detail };
      }), offset, LEDGER_PAGE_SIZE);
    } else if (section === "standing" && target) {
      const { state, reason, changedAt } = await quests.standingFor(questId);
      page = { state, reason, changedAt };
    } else if (section === "ravens" && !target) {
      const hints = ravenOutpostLookup(db);
      const rows = pendingRavens(db, offset, LEDGER_PAGE_SIZE + 1).map(raven => ({
        id: raven.id, line: raven.line, link: raven.link, possibleOutposts: hints(raven),
      }));
      page = ledgerPage(rows, offset, LEDGER_PAGE_SIZE);
    } else if (section === "history") {
      page = readHistoryPage(db, questId, offset, LEDGER_PAGE_SIZE, kind);
    } else if (section === "plan" || section === "notes" || ((section === "held" || section === "wakes") && !target)) {
      page = readLedger(db, questId, section, offset);
    } else if (section === "charter" && quest.kind === "outpost") {
      page = readLedger(db, questId, "charter", offset);
    } else {
      throw new Error(section === "charter" ? 'Use section: "charter" with an outpost questId.'
        : 'For "ravens", "held" or "wakes", omit questId.');
    }
    requireHome(threadId);
    const json = JSON.stringify({ section, ...page });
    requireBytes("Home ledger page", json, settings().ledgerPageBytes);
    return json;
  }

  async function sweepEffects(signal: AbortSignal) {
    for (const id of dueDeliveries(db, now(), "ask-effect")) {
      if (signal.aborted) return;
      const row = readDelivery(db, id)!;
      if (deliveryHeld(db, row.questId)) continue;
      const ask = readAsk(db, row.event);
      if (!ask?.effect || ask.heldActId || ask.answer?.by !== "user" || ask.answer.option !== 1) {
        throw new Error("A queued ask effect must refer to an approved proposal.");
      }
      const effect = ask.effect;
      const outpost = effect.kind === "open-outpost" || effect.kind === "outpost-charter";
      const failOutpost = (reason: string) => { if (failAskEffect(db, ask, reason, now())) asks.refresh(ask.id); };
      try {
        let target: string;
        let applied = true;
        if (effect.kind === "open-outpost") {
          const alreadyOpened = db.prepare<[string], string>("SELECT quest_id FROM quests WHERE opening_ask_id = ?").pluck().get(ask.id);
          const charter = parseCharterText(effect.charter);
          target = alreadyOpened ?? (await quests.startManaged({ kind: "outpost", goal: charter.instructions, charter, projectId: effect.projectId,
            name: effect.name, openingAskId: ask.id, startedBy: ask.threadId })).quest.questId;
        } else if (effect.kind === "home-quest-close") {
          target = ask.questId;
          const { closed, failures } = await quests.applyHomeClose(ask, effect);
          const at = now();
          const failed = db.transaction(() => {
            if (failures.length) {
              if (!failAskEffect(db, ask, failures.join("\n"), at)) return false;
            } else {
              if (!db.prepare("UPDATE outbox SET state = 'sent' WHERE id = ? AND state = 'pending'").run(id).changes) return false;
              appendHistory(db, { questId: row.questId, at, kind: "ask-effect-applied",
                detail: { askId: ask.id, effect: effect.kind, target } });
            }
            const verb = effect.dropped ? "Dropped" : "Closed";
            const event = [
              `${verb} ${closed.length} ${closed.length === 1 ? "quest" : "quests"} on card “${ask.question}”${closed.length ? ": " + closed.join(", ") : ""}.`,
              closed.length ? effect.targets[0]?.claims.summary : undefined, ...failures,
            ].filter(Boolean).join("\n");
            enqueueWake(db, { id: `home-close-result:${ask.id}`, questId: ask.questId, kind: "quest-closed", event }, at);
            return failures.length > 0;
          }).immediate();
          if (failed) asks.refresh(ask.id);
          continue;
        } else if (effect.kind === "quest-close" || effect.kind === "auto-close" || effect.kind === "auto-close-criteria" || effect.kind === "outpost-charter") {
          target = ask.questId;
          applied = await quests.applyQuestEffect(ask);
        } else if (effect.kind === "replace-keeper") {
          const questId = effect.questId as QuestId;
          target = questId;
          if (deliveryHeld(db, questId) || readSpendHold(db, questId)) continue;
          applied = readSlot(db, questId)?.revision === effect.revision && readQuest(db, questId)?.state === "open";
          if (applied) await replacement.replace(questId, effect.reason, { expectedRevision: effect.revision });
        } else {
          throw new Error("Spend cap effects are applied with the answer, not queued.");
        }
        if (!applied && outpost) {
          failOutpost("The outpost, its Keeper or its charter changed before the decision could apply.");
          continue;
        }
        db.transaction(() => {
          const state = applied ? "sent" : "cancelled";
          if (!db.prepare("UPDATE outbox SET state = ? WHERE id = ? AND state = 'pending'").run(state, id).changes) return;
          appendHistory(db, { questId: row.questId, at: now(), kind: applied ? "ask-effect-applied" : "ask-effect-superseded",
            detail: { askId: ask.id, effect: effect.kind, target } });
        }).immediate();
      } catch (error) {
        if (outpost) {
          failOutpost(error instanceof Error ? error.message : "Tavern could not apply the confirmed outpost change.");
          continue;
        }
        db.prepare("UPDATE outbox SET attempts = attempts + 1, not_before = ? WHERE id = ? AND state = 'pending'")
          .run(now() + Math.min(settings().deliveryRetryCeilingMinutes * 60_000, SWEEP_MS * (row.attempts + 1)), id);
        bb.log.warn(`Tavern could not apply ask ${ask.id}: ${String(error)}`);
      }
    }
  }

  return { start, status, failed, isCurrent, replaceHome, startWork, replaceWork, tell, ledger, sweepHealth, sweepEffects };
}

export type Home = ReturnType<typeof createHome>;
