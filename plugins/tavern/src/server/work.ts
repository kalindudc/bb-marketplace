import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { forgeChange, forgeOid, forgeRepository } from "../core/forge-events.ts";
import { forgeAdapters, renderForgeRecipe } from "../core/forges.ts";
import { alwaysAskKinds } from "../core/held-acts.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { ownReview } from "../core/own-review.ts";
import { literalDraftArgv, matchCommand } from "../core/matcher.ts";
import { grantDirectory, readGuardRecords } from "../guard/grants-file.ts";
import type { Settings } from "../core/settings.ts";
import { isMerged } from "../core/work.ts";
import type { Database } from "../store/db.ts";
import { prepareRollback } from "../store/deploys.ts";
import { watchedItem } from "../store/forge-events.ts";
import { appendHistory } from "../store/history.ts";
import type { JournalStore } from "../store/journal.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readQuest } from "../store/quests.ts";
import { readSlot } from "../store/slots.ts";
import { applyWorkFact, readWork, readWorkUrl, setDependencies, type Dependency } from "../store/work.ts";
import { resolveThreadIdentity } from "./identity.ts";
import type { createForgeService } from "./forges/state.ts";
import { intake, intakeDeploys } from "./forges/intake.ts";
import { forgeCallGate } from "./forges/poller.ts";
import { requireBytes } from "./limit-settings.ts";

export type WorkDraft = {
  id: string; kind?: "pr" | "deploy" | "rollback"; title?: string; track?: string;
  step?: string | null; owner?: string | null; dependsOn?: Dependency[];
  forge?: string; url?: string; // A deployment may point to its change, but is not that change.
  command?: string; undo?: string; reverts?: string;
};

export function createWork(bb: BbPluginApi, db: Database, journal: JournalStore,
  forges: ReturnType<typeof createForgeService>, settings: () => Readonly<Settings>, dataDir: string, now = Date.now) {
  function active(threadId: ThreadId, questId: QuestId) {
    const actor = resolveThreadIdentity(db, threadId);
    return actor?.questId === questId && actor.job !== "descendant" &&
      actor.state !== "fenced" && readQuest(db, questId)?.state === "open" ? actor : undefined;
  }

  function metadata(questId: QuestId, item: WorkDraft) {
    const { planItemBytes, reportEvidenceBytes } = settings();
    for (const [label, value] of [["Work ID", item.id], ["Title", item.title], ["Track", item.track], ["URL", item.url]] as const) {
      requireBytes(label, value, planItemBytes);
    }
    if (item.step && !journal.read(readSlot(db, questId)!.threadId).some(row => row.id === item.step)) {
      throw new Error("Use a step ID from this Keeper's journal.");
    }
    if (item.owner && !active(item.owner, questId)) throw new Error("Choose a live worker on this quest or omit owner for the Keeper.");
    const owner = item.owner === readSlot(db, questId)?.threadId ? null : item.owner;
    requireBytes("Rollback command", item.command, reportEvidenceBytes);
    requireBytes("Rollback undo", item.undo, reportEvidenceBytes);
    if ((item.kind === "rollback" || item.command !== undefined || item.undo !== undefined) &&
      (item.kind !== "rollback" || !item.command || !item.undo)) throw new Error("A rollback needs both its exact command and its undo.");
    return { ...item, owner };
  }

  function audit(questId: QuestId, kind: string, detail: Record<string, unknown>) {
    appendHistory(db, { questId, at: now(), kind, detail });
  }

  function plan(questId: QuestId, items: WorkDraft[]) {
    if (!items.length || items.length > settings().workBatchSize) throw new Error("Choose a batch within the Work planning batch size setting.");
    db.transaction(() => {
      for (const draft of items) {
        const item = metadata(questId, draft);
        if (!item.title || !item.track) throw new Error("Planning needs an id, title and track for each item.");
        if (item.kind !== "deploy" && item.url) throw new Error("Plan a change without its URL; Tavern links it when its draft opens, or register it.");
        if (item.kind === "deploy" && !!item.url !== !!item.forge) throw new Error("Give both the forge and its change URL for a deploy.");
        if (item.reverts) {
          const reverted = readWork(db, questId, item.reverts);
          if ((item.kind && item.kind !== "pr") || !reverted || reverted.kind !== "pr" || !isMerged(reverted)) {
            throw new Error("A revert draft must name a merged PR on this quest.");
          }
        }
        const adapter = item.forge && forges.adapterFor(item.forge, settings());
        const change = adapter && item.url ? forgeChange(item.url, adapter.refs.path).change : null;
        db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, step, owner_thread_id, forge, url,
          rollback_command, rollback_undo, reverts, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(questId, item.id, item.kind ?? "pr", item.title, item.track, item.step ?? null, item.owner ?? null,
            item.forge ?? null, change, item.command ?? null, item.undo ?? null, item.reverts ?? null, now());
      }
      for (const item of items) if (item.dependsOn) setDependencies(db, questId, item.id, item.dependsOn);
      audit(questId, "work-planned", { items: items.map(({ id }) => id) });
    }).immediate();
    return { items: items.map(({ id }) => id) };
  }

  function update(questId: QuestId, draft: WorkDraft) {
    const item = metadata(questId, draft);
    if (item.kind || item.url || item.forge || item.command || item.undo || item.reverts) throw new Error("Update only a work item's title, track, owner, step or dependencies.");
    return db.transaction(() => {
      const old = readWork(db, questId, item.id);
      if (!old) throw new Error("Work item not found.");
      if (item.dependsOn) setDependencies(db, questId, item.id, item.dependsOn);
      db.prepare(`UPDATE work_items SET title = ?, track = ?, step = ?, owner_thread_id = ?, updated_at = ?
        WHERE quest_id = ? AND id = ?`).run(item.title ?? old.title, item.track ?? old.track,
        item.step === undefined ? old.step : item.step, item.owner === undefined ? old.owner : item.owner, now(), questId, item.id);
      audit(questId, "work-updated", { id: item.id });
      return readWork(db, questId, item.id)!;
    }).immediate();
  }

  async function checkout(threadId: ThreadId, signal?: AbortSignal) {
    const thread = await bb.sdk.threads.get({ threadId, signal });
    if (!thread.environmentId) throw new Error("The work owner needs a bb Git checkout.");
    const [env, config] = await Promise.all([bb.sdk.environments.get({ environmentId: thread.environmentId, signal }), bb.sdk.system.config()]);
    if (!env.isGitRepo || !env.path || env.hostId !== config.primaryHostId || env.projectId !== thread.projectId) {
      throw new Error("This forge lookup needs a Git checkout on the primary host.");
    }
    return env.path;
  }

  async function headOf(cwd: string, signal?: AbortSignal) {
    const run = forges.runner(settings(), signal);
    const [origin, branch, sha] = await Promise.all([
      run("git", cwd, ["remote", "get-url", "origin"]), run("git", cwd, ["symbolic-ref", "--short", "HEAD"]),
      run("git", cwd, ["rev-parse", "HEAD"]),
    ]);
    if (!origin || !branch || !sha || !forgeOid.test(sha)) throw new Error("Use a named branch with an origin and a commit.");
    const path = origin.replace(/\.git$/, "").replace(/^git@([\w.-]+):/, "https://$1/").replace(/^ssh:\/\/git@/, "https://");
    return { repository: forgeRepository(path, "").url, branch, sha: sha.toLowerCase() };
  }

  async function register(questId: QuestId, threadId: ThreadId, draft: WorkDraft, signal?: AbortSignal,
    proof?: "tavern-open" | "guarded-draft") {
    const item = metadata(questId, draft);
    if (item.reverts) throw new Error("Set reverts when planning the draft, before registering it.");
    const old = readWork(db, questId, item.id);
    if (old?.kind && old.kind !== "pr") throw new Error("A PR cannot replace a deploy or rollback item.");
    const { forge, url } = item;
    const owner = item.owner === undefined ? old?.owner ?? null : item.owner;
    const slot = readSlot(db, questId)!;
    const actor = owner ?? slot.threadId;
    if (!forge || !url) throw new Error("Registration needs a forge ID and URL.");
    const adapter = forges.adapterFor(forge, settings());
    const change = forgeChange(url, adapter.refs.path).change;
    const existing = readWorkUrl(db, questId, forge, change);
    if (existing?.own) return existing;
    if (old?.url && old.url !== change) throw new Error("This work item already tracks another change.");
    const cwd = await checkout(actor, signal);
    const info = await forges.state(forge, { cwd, selector: change }, settings, signal);
    const state = info.state === "open" ? "in-review" : info.state;
    const config = settings();
    return db.transaction(() => {
      if (!active(threadId, questId) || !active(actor, questId)) throw new Error("The Keeper or work owner changed.");
      const current = readWorkUrl(db, questId, forge, change);
      if (current?.own) return current;
      const id = current?.id ?? item.id;
      const otherOwn = db.prepare("SELECT 1 FROM work_items WHERE url = ? AND own = 1").get(change);
      const own = proof && !otherOwn ? 1 : 0;
      const prior = readWork(db, questId, id);
      if (prior && (prior.kind !== "pr" || prior.url && prior.url !== change)) throw new Error("This work item already tracks another target.");
      if (!prior && (!item.track || !item.title)) throw new Error("Set a title and track when registering a new item.");
      if (!prior) plan(questId, [{ id, title: item.title, track: item.track, owner, step: item.step }]);
      if (prior && (item.owner !== undefined || item.step !== undefined || item.title || item.track)) {
        update(questId, { id, owner: item.owner, step: item.step, title: item.title, track: item.track });
      }
      db.prepare(`UPDATE work_items SET forge = ?, url = ?, checkout = ?, own = ?, updated_at = ? WHERE quest_id = ? AND id = ?`)
        .run(forge, change, cwd, own, now(), questId, id);
      if (item.dependsOn) setDependencies(db, questId, id, item.dependsOn);
      applyWorkFact(db, questId, id, state, now(), config.trackUnblockWakes ? config.workUnblockedFoldSeconds * 1_000 : null);
      audit(questId, "work-registered", { id, forge, url: change, own: !!own, source: proof ?? "tracking" });
      return readWork(db, questId, id)!;
    }).immediate();
  }

  async function open(questId: QuestId, threadId: ThreadId, id: string, requestedForge: string | undefined, base: string, body: string, signal?: AbortSignal) {
    const item = readWork(db, questId, id);
    if (!item || item.kind !== "pr" || item.url) throw new Error("Choose a planned PR without a URL.");
    if (item.forge && requestedForge !== undefined && requestedForge !== item.forge) {
      throw new Error("Choose the planned PR's forge.");
    }
    const forge = item.forge ?? requestedForge;
    if (!forge) throw new Error("Choose an enabled forge adapter.");
    if (deliveryHeld(db, questId)) throw new Error("Resume this quest before opening a draft.");
    if (!/^[\w./-]+$/.test(base) || base.startsWith("-")) throw new Error("Choose a base branch.");
    requireBytes("Draft body", body, settings().reportEvidenceBytes);
    const cwd = await checkout(item.owner ?? threadId, signal);
    const head = await headOf(cwd, signal);
    if (await forges.find(forge, { cwd, repository: head.repository, head: head.branch }, settings, signal)) {
      throw new Error("This branch already has an open change. Register it instead.");
    }
    if (!active(threadId, questId) || deliveryHeld(db, questId)) throw new Error("The quest changed before opening the draft.");
    const { url } = await forges.openDraft(forge, { cwd, remote: head.repository, head: head.branch, base, title: item.title, body }, settings, signal);
    if (forgeChange(url, forges.adapterFor(forge, settings()).refs.path).url !== head.repository) {
      throw new Error("The forge returned a draft in a different repository.");
    }
    return register(questId, threadId, { id, forge, url }, signal, "tavern-open");
  }

  async function refresh(questId: QuestId, id: string, signal?: AbortSignal) {
    const item = readWork(db, questId, id);
    if (!item?.url || !item.forge) throw new Error("Register this work item with a forge before refreshing it.");
    const cwd = item.checkout ?? await checkout(item.owner ?? readSlot(db, questId)!.threadId, signal);
    const adapter = forges.adapterFor(item.forge, settings());
    if (item.kind === "pr") {
      const { state } = await forges.state(item.forge, { cwd, selector: item.url }, settings, signal);
      if (state !== "merged" || item.state !== "deployed" && item.state !== "deploy-failed") {
        const config = settings();
        applyWorkFact(db, questId, id, state === "open" ? "in-review" : state, now(),
          config.trackUnblockWakes ? config.workUnblockedFoldSeconds * 1_000 : null);
      }
    } else if (item.kind === "deploy") {
      const url = item.url;
      const ref = forgeChange(url, adapter.refs.path);
      const changes = await forges.watch(item.forge, cwd, [{ url }], undefined, settings, signal);
      const merged = changes.events.find(event => event.kind === "state" && event.state === "merged" && event.mergeCommit);
      if (merged?.kind !== "state" || !merged.mergeCommit) throw new Error("The forge has not reported a merge commit for that deploy.");
      const deploys = await forges.deploys(item.forge, cwd, [{ repository: ref.url, sha: merged.mergeCommit, change: url }], undefined, settings, signal);
      if (!deliveryHeld(db, questId)) {
        const watching = watchedItem(db, questId, id);
        if (watching && !watching.mergeCommit) {
          intake(db, watching, { ...changes, events: [merged] }, false, now(), settings(), () => watching.nextWatch);
        }
        const config = settings();
        const current = () => !signal?.aborted && !deliveryHeld(db, questId) && readQuest(db, questId)?.state === "open";
        const gate = forgeCallGate(db, item.forge, config.forgeCallsPerHour, now, current);
        const compare = adapter.compare?.bind(adapter, forges.runner(config, signal, gate));
        await intakeDeploys(db, item.forge, ref.url, adapter.refs.path, [questId], deploys,
          forges.runner(config, signal), now(), config, current, compare && ((before, sha, needed) =>
            compare({ cwd: homedir(), repository: ref.url, before, sha, needed })));
      }
    }
    return readWork(db, questId, id)!;
  }

  function owns(questId: QuestId, threadId: ThreadId, forge: string, url: string) {
    const actor = active(threadId, questId);
    const item = readWorkUrl(db, questId, forge, url);
    return !!actor && !!item?.own && item.kind === "pr" && (actor.job === "keeper" || item.owner === threadId);
  }

  async function reviewAllowed(threadId: ThreadId, argv: string[]) {
    if (alwaysAskKinds(settings().alwaysAsk).includes("send")) return false;
    const actor = resolveThreadIdentity(db, threadId);
    if (!actor || !active(threadId, actor.questId) || deliveryHeld(db, actor.questId)) return false;
    const review = ownReview(argv, forgeAdapters(settings().forgeProfiles));
    if (!review) return false;
    const url = ("url" in review && !review.comment) ? review.url
      : await forges.reviewTarget(review, await checkout(threadId), settings);
    return !!url && !alwaysAskKinds(settings().alwaysAsk).includes("send") && !deliveryHeld(db, actor.questId) &&
      owns(actor.questId, threadId, review.forge, url);
  }

  async function registerDraftReceipt(threadId: ThreadId, argv: string[], url: string) {
    const actor = resolveThreadIdentity(db, threadId);
    if (!actor || !active(threadId, actor.questId)) return false;
    const adapter = forgeAdapters(settings().forgeProfiles).find(row => row.program === argv[0] && row.enabled &&
      !row.invalid && row.classify(argv.slice(1))?.kind === "draft");
    if (!adapter) return false;
    const { questId } = actor;
    const cwd = await checkout(threadId);
    const { change, url: repository } = forgeChange(url, adapter.refs.path);
    const receipt = readGuardRecords(grantDirectory(dataDir, threadId)).reverse().find(row => {
      const shell = row.match.shell;
      return row.threadId === threadId && row.decision === "recorded" && row.draftUrl === url &&
        row.match.kind === "recorded" && shell?.cwd === cwd &&
        JSON.stringify(literalDraftArgv(shell.source)) === JSON.stringify(argv);
    });
    if (!receipt) return false;
    const head = await headOf(cwd);
    if (head.repository !== repository) return false;
    const remote = await forges.ownership(adapter.id, cwd, change, head.branch, settings);
    const createdAt = typeof remote?.createdAt === "string" ? Date.parse(remote.createdAt) : NaN;
    const earliest = (Math.floor(receipt.at / 1_000) - settings().forgeClockSkewSeconds) * 1_000;
    if (typeof remote?.head !== "string" || remote.head.toLowerCase() !== head.sha ||
        !Number.isFinite(createdAt) || !Number.isFinite(receipt.at) || createdAt < earliest) return false;
    const keeper = readSlot(db, questId)!.threadId;
    const owner = actor.job === "keeper" ? null : threadId;
    const prior = readWorkUrl(db, questId, adapter.id, change);
    const planned = db.prepare<[QuestId, ThreadId | null, string], string>(`
      SELECT id FROM work_items WHERE quest_id = ? AND owner_thread_id IS ? AND kind = 'pr' AND url IS NULL
      AND (forge IS NULL OR forge = ?) LIMIT 2
    `).pluck().all(questId, owner, adapter.id);
    const id = prior?.id ?? (planned.length === 1 ? planned[0] : `W-${randomUUID()}`);
    const row = await register(questId, keeper, { id,
      ...(!readWork(db, questId, id) && { title: "Draft change", track: "Unassigned" }), forge: adapter.id, url: change, owner }, undefined, "guarded-draft");
    return !!row.own;
  }

  function recipes(item: { forge: string | null; url: string | null; kind: string }) {
    if (item.kind !== "pr" || !item.url || !item.forge) return [];
    const adapter = forgeAdapters(settings().forgeProfiles).find(row => row.id === item.forge && row.enabled && !row.invalid);
    if (!adapter) return [];
    return adapter.recipes.map(({ capability }) => {
      const argv = renderForgeRecipe(adapter, capability, { change: item.url!, body: "TAVERN_BODY", comment: "TAVERN_COMMENT",
        reviewer: "TAVERN_REVIEWER", thread: "TAVERN_THREAD" });
      return { capability, argv };
    });
  }

  function rollback(questId: QuestId, item: string, command: string, undo: string, environment?: string) {
    const { reportEvidenceBytes, forgeEventTextBytes } = settings();
    requireBytes("Rollback command", command, reportEvidenceBytes);
    requireBytes("Rollback undo", undo, reportEvidenceBytes);
    requireBytes("Environment", environment, forgeEventTextBytes);
    if (matchCommand(command, { cwd: process.cwd() }).kind !== "production") {
      throw new Error("A rollback must be a command the guard holds for production approval.");
    }
    return db.transaction(() => {
      const details = prepareRollback(db, questId, item, command, undo, environment);
      audit(questId, "work-rollback-prepared", { item, environment: details.environment });
      return { ...details, notice: "Recorded only. If the guard holds it, use the exact production approval card." };
    }).immediate();
  }

  return { plan, update, register, open, refresh, rollback, reviewAllowed, registerDraftReceipt, recipes, checkout };
}

export type Work = ReturnType<typeof createWork>;
