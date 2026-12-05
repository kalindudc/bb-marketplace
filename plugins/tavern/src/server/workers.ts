import type { BbPluginApi, MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { memberTitle, rememberMemberTitle } from "./member-titles.ts";
import { resolve } from "node:path";
import { AGENT_BUDGET } from "../agents/budget.ts";
import { wakeEventBytes } from "../agents/wake.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { JOBS, modelFamily, type WorkerJob } from "../core/jobs.ts";
import { pickWorkerName } from "../core/names.ts";
import { KEEPER_NOTE_OWNER } from "../core/notes.ts";
import { configuredNamePool } from "../store/member-names.ts";
import { matchingPlacement, placementBranch, placementFor, type Placement } from "../core/placement.ts";
import { withinBytes } from "../core/text.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { enqueueWake } from "../store/outbox.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readQuest } from "../store/quests.ts";
import { readSpendHold } from "../store/spend.ts";
import type { VerdictInput } from "../store/verdicts.ts";
import { insertWorker, markWorkerReported, readWorker, releaseWorker } from "../store/workers.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { classifyDispatch } from "./provenance.ts";
import type { QuestService } from "./quests.ts";
import type { Settings } from "../core/settings.ts";
import type { Verdicts } from "./verdicts.ts";
import { requireBytes } from "./limit-settings.ts";
import { checkPlacedRelease } from "./placed-release.ts";
import type { Spend } from "./spend.ts";
import { deferRoundForTell } from "../store/wakes.ts";
import { roundInterval, scheduleRound } from "./wakes.ts";

type Hire = { job: WorkerJob; brief: string; name?: string; model?: string; environment?: string; maker?: ThreadId; roundMinutes?: number };
type Report = { status: "done" | "blocked" | "question"; summary: string; evidence?: string; verdict?: VerdictInput };
type Starting = Hire & { questId: QuestId; parent: ThreadId; projectId: string; name: string; model: string; placement?: Placement; limits: Readonly<Settings>; bound?: ThreadId; stopping?: boolean };

export function createWorkers(
  bb: BbPluginApi, db: Database, identity: PluginIdentity, quests: QuestService,
  settings: () => Promise<Readonly<Settings>>, verdicts: Verdicts, now = Date.now, spend?: Spend,
) {
  const starting = new Map<string, Starting>();

  async function stopOrphan(threadId: ThreadId) {
    try { await bb.sdk.threads.stop({ threadId }); }
    catch (error) { bb.log.warn(`Tavern could not stop unbound worker ${threadId}: ${String(error)}`); }
  }

  async function hire(threadId: ThreadId, input: Hire) {
    const questId = quests.keeperQuest(threadId);
    if (deliveryHeld(db, questId)) throw new Error("This quest is paused.");
    if (readQuest(db, questId)?.state === "closed") throw new Error("This quest is closed.");
    await spend?.checkCap(questId);
    if (readSpendHold(db, questId)) throw new Error("This quest reached its spend cap.");
    const brief = input.brief.trim();
    if (!brief || Buffer.byteLength(input.brief) > AGENT_BUDGET.roles.smith.brief) {
      throw new Error("Give the worker a brief of 1 to 8,000 UTF-8 bytes.");
    }
    const preset = JOBS[input.job];
    const options = await settings();
    if (input.roundMinutes !== undefined) {
      if (readQuest(db, questId)?.kind !== "outpost") throw new Error("Standing rounds are only for outposts.");
      roundInterval(input.roundMinutes, options);
    }
    const parent = await bb.sdk.threads.get({ threadId });
    const { primaryHostId } = await bb.sdk.system.config();
    const rule = input.environment === undefined ? matchingPlacement(options.placementRules, input.job, parent.projectId) : undefined;
    let makerBranch: string | undefined;
    if (input.maker && input.job !== "warden") throw new Error("Only a Warden hire can name a maker.");
    if (rule && input.maker) {
      const maker = ownedWorker(threadId, input.maker);
      if (maker.placementRule !== null) {
        const source = await bb.sdk.threads.get({ threadId: maker.threadId });
        const checkout = source.environmentId && await bb.sdk.environments.get({ environmentId: source.environmentId });
        if (!checkout || checkout.projectId !== parent.projectId || !checkout.branchName) {
          throw new Error("The placed maker has no branch yet. Wait for its checkout before hiring the Warden.");
        }
        makerBranch = checkout.branchName;
      }
    }
    if (!rule && !primaryHostId) throw new Error("No local host is available for a guarded worker.");
    const reused = rule || input.environment === "local" ? null
      : input.environment ?? (preset.environment === "reuse" ? parent.environmentId : null);
    if (reused) {
      const env = await bb.sdk.environments.get({ environmentId: reused });
      if (env.projectId !== parent.projectId || env.hostId !== primaryHostId) {
        throw new Error("Choose an environment for this quest on the local guarded host.");
      }
      if (input.job === "warden") {
        const makers = db.prepare<[QuestId, QuestId], ThreadId>(`
          SELECT thread_id FROM slot_holders WHERE quest_id = ?
          UNION SELECT thread_id FROM workers WHERE quest_id = ?
        `).pluck().all(questId, questId);
        for (const maker of makers) {
          let source;
          try { source = maker === parent.id ? parent : await bb.sdk.threads.get({ threadId: maker }); }
          catch (error) {
            if (error instanceof Error && "status" in error && (error.status === 404 || error.status === 410)) continue;
            throw error;
          }
          if (!source.environmentId) continue;
          const refuse = () => { throw new Error("Choose a Warden checkout separate from the maker's checkout."); };
          if (source.environmentId === reused) refuse();
          if (env.path) {
            const other = await bb.sdk.environments.get({ environmentId: source.environmentId });
            if (other.hostId === env.hostId && other.path && resolve(other.path) === resolve(env.path)) refuse();
          }
        }
      }
    } else if (!rule && preset.environment === "reuse" && input.environment !== "local") {
      throw new Error("The Keeper has no environment to reuse. Name a local environment.");
    }
    const reasoning = options[`${input.job}Reasoning`].trim();
    quests.keeperQuest(threadId);
    if (deliveryHeld(db, questId)) throw new Error("This quest is paused.");
    if (readSpendHold(db, questId)) throw new Error("This quest reached its spend cap.");
    const quest = readQuest(db, questId);
    if (!quest || quest.state === "closed") throw new Error("This quest is closed.");
    const party = db.prepare<[QuestId], { name: string; state: string; placementRule: string | null }>(
      "SELECT name, state, placement_rule AS placementRule FROM workers WHERE quest_id = ?",
    ).all(questId);
    const unbound = [...starting.values()].filter((hire) => hire.questId === questId && !hire.bound);
    if (party.filter(({ state }) => state !== "released").length + unbound.length >= options.workersPerQuest) {
      throw new Error(`This quest is at its worker cap (${options.workersPerQuest}). Release a worker first.`);
    }
    const placedNames = party.filter(({ placementRule }) => placementRule !== null).map(({ name }) => name);
    const named = input.name?.trim();
    const usedNames = [...party, ...unbound].map(({ name }) => name.toLowerCase());
    if (named?.toLowerCase() === KEEPER_NOTE_OWNER) throw new Error("The worker name “Keeper” is reserved. Choose another name.");
    if (named && usedNames.includes(named.toLowerCase())) throw new Error("A worker in this quest already used that name. Choose another name.");
    const name = named || pickWorkerName([...usedNames, KEEPER_NOTE_OWNER], configuredNamePool(db, options, `${input.job}Names`));
    const placement = rule && placementFor(rule, { questId, questShortName: quest.shortName, name, primaryHostId, makerBranch });
    if (placement && (placedNames.some(used => placementBranch(questId, quest.shortName, used) === placement.branch) ||
        unbound.some(hire => hire.placement?.branch === placement.branch))) {
      throw new Error("A placed worker already used this branch. Choose a different worker name.");
    }
    const model = input.model?.trim() || placement?.model || options[`${input.job}Model`].trim();
    const pending: Starting = { ...input, questId, parent: threadId, projectId: parent.projectId, brief, name, model, placement, limits: options };
    const token = randomUUID();
    starting.set(token, pending);
    try {
      const thread = await bb.sdk.threads.spawn({
        projectId: parent.projectId, providerId: "pi", parentThreadId: threadId, parentNotifications: "off",
        environment: placement?.environment ?? (reused ? { type: "reuse", environmentId: reused } : {
          type: "host", hostId: primaryHostId!, workspace: { type: "managed-worktree", baseBranch: { kind: "default" } },
        }),
        title: memberTitle(name, brief), prompt: brief, pluginMetadata: {},
        pluginSubmission: { pluginId: identity.pluginId, data: token },
        ...(model ? { model } : {}), ...(reasoning ? { reasoningLevel: reasoning } : {}),
      });
      if (pending.bound !== thread.id) {
        if (!pending.stopping) await stopOrphan(thread.id);
        throw new Error("BB did not bind the worker before its first turn.");
      }
      return { threadId: thread.id, job: input.job, name };
    } finally {
      starting.delete(token);
    }
  }

  async function bindFirstTurn(context: MessageDispatchHookContext) {
    const { thread, experimental_submission: submission, originPluginId, queuedMessages } = context;
    if (thread.originPluginId !== identity.pluginId || !thread.parentThreadId) return;
    const owner = resolveThreadIdentity(db, thread.id);
    if (owner && owner.job !== "descendant") {
      if (owner.state === "fenced" && owner.job !== "keeper" &&
          (originPluginId === identity.pluginId || queuedMessages.some((row) => row.originPluginId === identity.pluginId))) {
        return { action: "reject" as const, message: "This worker has been released from the quest." };
      }
      return;
    }
    const pending = submission?.pluginId === identity.pluginId && typeof submission.data === "string"
      ? starting.get(submission.data) : undefined;
    if (!pending || pending.bound || pending.parent !== thread.parentThreadId ||
        pending.projectId !== thread.projectId || thread.providerId !== "pi") {
      if (classifyDispatch(context).every(({ kind }) => kind === "typed")) return { action: "proceed" as const };
      await stopOrphan(thread.id);
      return { action: "reject" as const, message: "Tavern could not bind this worker before its first turn. Hire it again." };
    }
    try {
      db.transaction(() => {
        if (quests.keeperQuest(pending.parent) !== pending.questId) throw new Error("The worker's Keeper changed.");
        const { questId, job, name, model, brief, placement, roundMinutes, limits } = pending;
        const at = now();
        if (readQuest(db, questId)?.state !== "open") throw new Error("This quest is closed.");
        const threadId = thread.id;
        const roundIntervalMs = roundMinutes === undefined ? undefined : roundInterval(roundMinutes, limits);
        insertWorker(db, { threadId, questId, job, name, family: modelFamily(model), brief, placementRule: placement?.rule, roundIntervalMs });
        rememberMemberTitle(db, threadId, memberTitle(name, brief));
        if (roundMinutes !== undefined) scheduleRound(db, questId, threadId, pending.parent, roundMinutes, limits, at);
        db.prepare("DELETE FROM guard_descendants WHERE thread_id = ?").run(threadId);
        appendHistory(db, { questId, at, kind: "worker-hired", detail: { threadId, job, name, ...(model && { model }), ...(placement && {
          placement: `placed by rule ${placement.rule}`, ...(placement.remote && { guard: "held by the machine's own policy" }),
        }) } });
      }).immediate();
      pending.bound = thread.id;
    } catch (error) {
      pending.stopping = true;
      await stopOrphan(thread.id);
      throw error;
    }
  }

  function ownedWorker(keeper: ThreadId, target: ThreadId, allowReleased = false) {
    const questId = quests.keeperQuest(keeper);
    const worker = readWorker(db, target);
    if (!worker || worker.questId !== questId || (!allowReleased && worker.state === "released")) {
      throw new Error("Choose an unreleased worker from this quest.");
    }
    return worker;
  }

  const queueTell = db.transaction((keeper: ThreadId, target: ThreadId, message: string, wakeBytes: number) => {
    const questId = quests.keeperQuest(keeper);
    if (readQuest(db, questId)?.state === "closed") throw new Error("This quest is closed.");
    ownedWorker(keeper, target);
    const limit = wakeEventBytes(identity, questId, wakeBytes);
    if (Buffer.byteLength(message) > limit) {
      throw new Error(`Shorten the tell to ${limit} bytes (wake limit: ${wakeBytes} bytes), or put the detail in a plan note or hire brief.`);
    }
    const at = now();
    deferRoundForTell(db, target, at);
    enqueueWake(db, { id: randomUUID(), questId, threadId: target, kind: "tell", event: message }, at);
    return "Message queued.";
  }).immediate;

  async function tell(keeper: ThreadId, target: ThreadId, message: string) {
    return queueTell(keeper, target, message, (await settings()).wakeBytes);
  }

  async function release(keeper: ThreadId, target: ThreadId) {
    const { questId, placementRule } = ownedWorker(keeper, target, true);
    const archive = placementRule !== null && await checkPlacedRelease(bb, target);
    db.transaction(() => {
      ownedWorker(keeper, target, true);
      releaseWorker(db, questId, target, now());
    }).immediate();
    if (placementRule !== null) {
      if (archive) await bb.sdk.threads.archive({ threadId: target });
      return { threadId: target, state: "released", stopping: false };
    }
    await bb.sdk.threads.stop({ threadId: target });
    const thread = await bb.sdk.threads.get({ threadId: target });
    return { threadId: target, state: "released", stopping: ["active", "starting", "stopping"].includes(thread.runtime.displayStatus) };
  }

  async function report(threadId: ThreadId, input: Report, signal: AbortSignal) {
    function canReport() {
      const owner = resolveThreadIdentity(db, threadId);
      if (!owner || owner.state === "fenced" || owner.job === "descendant" || owner.questKind === "home") {
        throw new Error("Only an active worker or the quest's current Keeper can report.");
      }
      return owner;
    }
    const owner = canReport();
    const { reportSummaryBytes, reportEvidenceBytes, reportFoldSeconds } = await settings();
    requireBytes("Report summary", input.summary, reportSummaryBytes);
    requireBytes("Report evidence", input.evidence, reportEvidenceBytes);
    if (input.verdict && owner.job !== "warden") throw new Error("Only a Warden can give a verdict.");
    if (input.verdict && !input.evidence?.trim()) throw new Error("Include the checks that support the verdict.");
    const checked = input.verdict && await verdicts.verify(threadId, owner.questId, input.verdict, signal);
    signal.throwIfAborted();
    return db.transaction(() => {
      const { questId, job } = canReport();
      const verdict = checked && verdicts.record(checked, input.evidence!);
      const at = now();
      const id = randomUUID();
      const { status, summary, evidence } = input;
      const author = job === "keeper";
      appendHistory(db, { questId, at, kind: author ? "keeper-check" : "worker-report",
        detail: { id, threadId, status, summary, evidence, verdict, ...(author && { label: "author evidence, not independent" }) } });
      if (!author) {
        markWorkerReported(db, threadId);
        const outcome = verdict ? ` ${verdict.result} ${verdict.commit} (${verdict.independence}).` : "";
        enqueueWake(db, { id, questId, kind: "report", foldMs: reportFoldSeconds * 1_000,
          event: `${threadId} reported ${status}.${outcome} ${withinBytes(summary, 500)}` }, at);
      }
      return { id, status, verdict, ...(author && { label: "author evidence, not independent" }) };
    }).immediate();
  }

  return { hire, bindFirstTurn, tell, release, report };
}

export type Workers = ReturnType<typeof createWorkers>;
