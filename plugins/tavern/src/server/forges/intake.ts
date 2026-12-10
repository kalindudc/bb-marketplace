import { shippedCommits } from "../../core/deploys.ts";
import { forgeDigest, forgeOid, normalizeDeploy, type ForgeDeploy, type ForgeEvent, type ForgePage } from "../../core/forge-events.ts";
import type { RunForgeAsync } from "../../core/forges.ts";
import type { QuestId, ThreadId } from "../../core/ids.ts";
import { cleanRavenText, httpsLink } from "../../core/raven.ts";
import type { Settings } from "../../core/settings.ts";
import { withinBytes } from "../../core/text.ts";
import type { WorkState } from "../../core/work.ts";
import type { Database } from "../../store/db.ts";
import { isDeployFailure, latestDeploy, previousDeploy, recordDeployment } from "../../store/deploys.ts";
import { forgeSummaryFromQuote, saveItemWatch, type WatchedItem } from "../../store/forge-events.ts";
import { appendHistory, recordForgeObservation } from "../../store/history.ts";
import { enqueueWake } from "../../store/outbox.ts";
import { deliveryHeld } from "../../store/pause.ts";
import { readQuest } from "../../store/quests.ts";
import { recordWakeFact } from "../../store/wakes.ts";
import { applyWorkFact, readWork } from "../../store/work.ts";
import { readWorker } from "../../store/workers.ts";
import { memberFailed } from "../wakes.ts";

const clean = (text: string, bytes: number) => withinBytes(cleanRavenText(text), bytes);
const line = (text: string, bytes: number) => clean(text, bytes).replace(/\n/g, " ");
const quote = (text: string) => text.split("\n").map(value => `> ${value}`).join("\n");

function signal(event: ForgeEvent): string | undefined {
  switch (event.kind) {
    case "review": return event.state === "commented" ? "review" : event.state;
    case "comment": return "comment";
    case "thread": return event.state === "resolved" ? undefined : "thread-" + event.state;
    case "check": return event.state === "first-failure" ? "checks-failed" : event.state === "all-green" ? "checks-passed" : undefined;
    case "merge-state": return event.state === "conflicting" ? "merge-conflict"
      : event.state === "mergeable" && event.decision === "approved" ? "merge-ready" : undefined;
    case "state": return event.state === "closed" || event.state === "merged" ? event.state : undefined;
    case "queue": return ({ queued: "queued", merging: undefined, removed: "dequeued", failed: "queue-failed" })[event.state];
  }
}

function slotOwner(db: Database, item: Pick<WatchedItem, "owner" | "questId">) {
  const worker = item.owner && readWorker(db, item.owner);
  if (worker && worker.questId === item.questId && worker.state === "active" && !memberFailed(db, worker.threadId)) return worker.threadId;
}

function observations(item: WatchedItem, rows: readonly ForgeEvent[], snapshot: boolean) {
  if (!snapshot) return chronological(rows);
  const state = rows.filter(row => row.kind === "state").at(-1);
  const queue = rows.filter(row => row.kind === "queue").at(-1);
  const previous = JSON.parse(item.snapshot) as Record<string, string>;
  if (!state) return chronological(rows);
  const changed = (key: string, row?: ForgeEvent) => {
    const different = previous[key] !== row?.id;
    if (row) previous[key] = row.id;
    else delete previous[key];
    if (different && row) return [{ ...row, id: forgeDigest(row.id, item.revision) } as ForgeEvent];
    return [];
  };
  const priorQueue = previous.queue;
  const aggregate = (row: ForgeEvent) => row.kind === "check" && (row.state === "first-failure" || row.state === "all-green");
  const checks = rows.filter(aggregate).at(-1);
  const merge = rows.filter(row => row.kind === "merge-state").at(-1);
  const queueEvents = changed("queue", queue ?? (priorQueue ? {
    v: 1, change: state.change, at: state.at, id: forgeDigest("dequeued", priorQueue), actor: "", kind: "queue", state: "removed",
  } : undefined));
  if (!queue) delete previous.queue;
  const result = [
    ...chronological(rows.filter(row => row.kind !== "state" && row.kind !== "merge-state" && row.kind !== "queue" && !aggregate(row))),
    ...changed("state", state), ...changed("merge", merge), ...changed("checks", checks), ...queueEvents,
  ];
  item.snapshot = JSON.stringify(previous);
  return result;
}

const chronological = <T extends ForgeEvent | ForgeDeploy>(rows: readonly T[]) => [...rows].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

function observePendingChecks(item: WatchedItem, rows: readonly ForgeEvent[], full: boolean) {
  const facts = JSON.parse(item.snapshot) as { checkHead?: string; pendingChecks?: string[] };
  const head = rows.filter(row => row.kind === "state").at(-1)?.head ?? facts.checkHead;
  const pending = new Set(full || head !== facts.checkHead ? [] : facts.pendingChecks);
  for (const event of rows) {
    if (event.kind !== "check" || (head && event.head && event.head !== head)) continue;
    const key = forgeDigest(event.check);
    if (event.state === "pending") pending.add(key);
    else if (event.state === "all-green") pending.clear();
    else pending.delete(key);
  }
  if (head) facts.checkHead = head;
  if (pending.size) facts.pendingChecks = [...pending];
  else delete facts.pendingChecks;
  item.snapshot = JSON.stringify(facts);
}

export function intake(db: Database, item: WatchedItem, page: ForgePage<ForgeEvent>,
  snapshot: boolean, at: number, settings: Readonly<Settings>, next: (active: boolean) => number) {
  const { questId, id } = item;
  db.transaction(() => {
    const current = readWork(db, questId, id);
    if (deliveryHeld(db, questId) || readQuest(db, questId)?.state !== "open" ||
        current?.forge !== item.forge || current.url !== item.url || current.state === "reverted") return;
    item = { ...item, owner: current.owner, revision: item.revision + 1 };
    const events = page.events.filter(event => event.change === item.url && (current.kind === "pr" || event.kind === "state"));
    const rows = observations(item, events, snapshot);
    if (current.kind === "pr") observePendingChecks(item, chronological(events), snapshot);
    const insert = db.prepare(`INSERT INTO forge_events
      (quest_id, item, event_id, kind, observed_at, at, actor, summary, text, woke, summary_bytes, change_head)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`);
    let state: WorkState = current.state;
    if (snapshot && item.cursor === page.cursor) {
      saveItemWatch(db, { ...item, nextWatch: next(!!item.active) });
      return;
    }
    // Snapshot state rows come after individual checks even if the forge changed state first.
    const foldAfter = snapshot && rows.some(({ kind }) => kind === "state" || kind === "merge-state" || kind === "queue")
      ? db.prepare<[QuestId], number>("SELECT COALESCE(MAX(id), 0) FROM history WHERE quest_id = ?").pluck().get(questId)!
      : 0;
    let woke = false;
    const last = (kind: ForgeEvent["kind"]) => page.events.filter((event): event is ForgeEvent =>
      event.kind === kind && event.change === item.url).at(-1);
    const merge = snapshot ? last("merge-state") : undefined;
    let decision: WorkState | undefined;
    let queue: WorkState | undefined;
    for (const event of rows) {
      const eventAt = Date.parse(event.at);
      const actor = line(event.actor, settings.forgeEventTextBytes);
      const own = !!actor && actor === page.viewer && (event.kind === "review" && event.state !== "commented" || event.kind === "comment" || event.kind === "thread");
      const wakeKind = signal(event);
      const label = wakeKind ?? `${event.kind}${event.state ? `-${event.state}` : ""}`;
      const text = clean(event.text ?? event.check ?? "", settings.forgeEventTextBytes);
      const shouldWake = !!wakeKind && !own && current.kind === "pr";
      const summary = line(text, settings.forgeWakeTextBytes);
      const quoted = text && withinBytes(quote(text), settings.forgeEventTextBytes);
      const summaryBytes = summary && forgeSummaryFromQuote(quoted, settings.forgeWakeTextBytes) === summary ? settings.forgeWakeTextBytes : null;
      if (!insert.run(questId, id, event.id, label, at, eventAt, actor, summaryBytes === null ? summary : "", quoted,
        Number(shouldWake), summaryBytes, event.kind === "state" ? event.head ?? null : null).changes) continue;
      recordForgeObservation(db, questId, at, { id, event: label, woke: shouldWake,
        ...(event.kind === "check" && event.head && { head: event.head }) }, settings.forgeFoldSeconds * 1_000, foldAfter);
      if (!own) {
        recordWakeFact(db, questId, { kind: "forge", item: id, is: label }, at);
        if (event.kind === "review" && label !== "review") recordWakeFact(db, questId, { kind: "forge", item: id, is: "review" }, at);
      }
      if (shouldWake) {
        const information = [
          actor && `Actor: ${line(actor, settings.forgeWakeTextBytes)}.`,
          clean(text, settings.forgeWakeTextBytes),
        ].filter(Boolean).join("\n");
        enqueueWake(db, { id: `forge:${forgeDigest(questId, id, event.id)}`, questId, kind: "forge", foldKey: id, foldMs: settings.forgeFoldSeconds * 1_000,
          threadId: wakeKind === "merge-ready" ? undefined : slotOwner(db, item),
          ...(event.kind === "review" && actor && { forgeReviewer: withinBytes(actor, 64) }),
          event: `${label}${information ? "\n" + quote(information) : ""}` }, at);
        woke = true;
      }
      if (event.kind === "state") {
        if (event.state === "closed" || event.state === "merged") {
          item.terminalAt = eventAt > 0 ? Math.min(eventAt, at) : at;
          item.mergeCommit = event.state === "merged" ? event.mergeCommit! : null;
          if (current.kind === "pr" && state !== "deployed" && state !== "deploy-failed") state = event.state;
        } else {
          item.terminalAt = item.mergeCommit = null;
          if (current.kind === "pr") state = event.state === "draft" ? "draft" : "in-review";
        }
        if (current.kind === "deploy") continue;
      }
      if (event.kind === "review" && (event.state === "approved" || event.state === "changes-requested") && !own) decision = event.state;
      if (event.kind === "merge-state" && event.decision) decision = event.decision === "review-required" ? "in-review" : event.decision;
      if (event.kind === "queue") queue = ["queued", "merging"].includes(event.state) ? "queued" : decision ?? "in-review";
    }
    if (current.kind === "pr" && state !== "draft" && item.terminalAt === null) {
      if (snapshot) {
        const train = last("queue");
        if (train && ["queued", "merging"].includes(train.state!)) queue = "queued";
        else if (state === "queued" && !train) queue = "in-review";
        if (merge?.kind === "merge-state" && merge.decision) {
          decision = merge.decision === "review-required" ? "in-review" : merge.decision;
        }
      }
      state = queue === "queued" ? queue : decision ?? queue ?? state;
    }
    applyWorkFact(db, questId, id, state, at, settings.trackUnblockWakes ? settings.workUnblockedFoldSeconds * 1_000 : null);
    saveItemWatch(db, { ...item, cursor: page.cursor, nextWatch: next(woke || !!item.active) });
  }).immediate();
}

type MergedItem = Pick<WatchedItem, "id" | "questId" | "owner"> & {
  sha: string; mergedAt: number; checkout: string | null;
};

export async function intakeDeploys(db: Database, forge: string, repository: string, changePath: string,
  quests: QuestId[], page: ForgePage<ForgeDeploy>, run: RunForgeAsync, at: number, settings: Readonly<Settings>,
  current: () => boolean, compare?: (before: string, sha: string, needed: ReadonlySet<string>) => Promise<Iterable<string>>) {
  const prefix = repository + changePath;
  const open = (questId: QuestId) => !deliveryHeld(db, questId) && readQuest(db, questId)?.state === "open";
  const merged = db.prepare<[string, string, string, string], MergedItem>(`
    SELECT w.quest_id AS questId, w.id, w.owner_thread_id AS owner, w.checkout, f.merge_commit AS sha, f.terminal_at AS mergedAt
    FROM work_items w JOIN forge_item_watch f ON f.quest_id = w.quest_id AND f.item = w.id
    WHERE w.quest_id IN (SELECT value FROM json_each(?)) AND w.forge = ? AND substr(w.url, 1, length(?)) = ?
      AND w.state <> 'reverted' AND f.merge_commit IS NOT NULL
    ORDER BY f.terminal_at DESC, w.id`).all(JSON.stringify(quests.filter(open)), forge, prefix, prefix);
  const linked = db.prepare<[number], { questId: QuestId; item: string }>(
    "SELECT quest_id AS questId, item FROM work_deployments WHERE deployment = ?");
  const link = db.prepare("INSERT INTO work_deployments (quest_id, item, deployment) VALUES (?, ?, ?) ON CONFLICT DO NOTHING");
  const insert = db.prepare(`INSERT INTO forge_events (quest_id, item, event_id, kind, observed_at, at, actor, summary, text, woke)
    VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?)`);
  const woke = new Set<QuestId>();
  for (const raw of chronological(page.events)) {
    if (!current() || !quests.some(open)) break;
    const event = normalizeDeploy(raw, settings.forgeEventTextBytes);
    if (!event?.environment) continue;
    if (event.url && (Buffer.byteLength(event.url) > settings.forgeEventTextBytes || !httpsLink(event.url))) delete event.url;
    const eventAt = Date.parse(event.at);
    const deployment = recordDeployment(db, forge, repository, event);
    if (deployment === undefined) continue;
    const existing = new Set(linked.all(deployment).map(row => row.questId + "/" + row.item));
    const candidates = merged.filter(item => item.mergedAt <= eventAt && !existing.has(item.questId + "/" + item.id));
    if (!candidates.length) continue;
    const checkout = candidates.find(item => item.checkout)?.checkout ?? null;
    const before = candidates.some(item => item.sha !== event.sha) ? previousDeploy(db, deployment) : undefined;
    const commits = await shippedCommits(run, checkout, before, event.sha);
    if (!current()) break;
    let comparisonError: { cause: unknown } | undefined;
    if (compare && before && before !== event.sha && forgeOid.test(before)) {
      const missing = new Set(candidates.map(item => item.sha).filter(sha => sha !== before && !commits.has(sha)));
      if (missing.size) {
        try { for (const sha of await compare(before, event.sha, missing)) commits.add(sha); }
        catch (cause) { comparisonError = { cause }; }
      }
    }
    if (!current()) break;
    const terminal = event.state === "success" || isDeployFailure(event.state);
    const label = event.state === "success" ? "deploy-succeeded" : terminal ? "deploy-failed" : `deploy-${event.state}`;
    db.transaction(() => {
      const recipients = new Map<string, { questId: QuestId; threadId?: ThreadId; ids: string[] }>();
      for (const item of candidates) {
        if (!commits.has(item.sha) || !open(item.questId)) continue;
        const work = readWork(db, item.questId, item.id);
        if (!work || work.state === "reverted" || work.forge !== forge || !work.url?.startsWith(prefix)) continue;
        if (!link.run(item.questId, item.id, deployment).changes) continue;
        const wake = terminal && latestDeploy(db, item.questId, item.id, event.environment)?.id === deployment;
        const summary = line(event.environment, settings.forgeWakeTextBytes);
        insert.run(item.questId, item.id, "deployment:" + deployment, label, at, eventAt, summary,
          withinBytes(quote(event.environment), settings.forgeEventTextBytes), Number(wake));
        appendHistory(db, { questId: item.questId, at, kind: "forge-event", detail: { id: item.id, event: label, woke: wake, deployment } });
        if (!wake) continue;
        recordWakeFact(db, item.questId, { kind: "forge", item: item.id, is: label }, at);
        if (latestDeploy(db, item.questId, item.id)?.id === deployment) {
          applyWorkFact(db, item.questId, item.id, event.state === "success" ? "deployed" : "deploy-failed", at,
            settings.trackUnblockWakes ? settings.workUnblockedFoldSeconds * 1_000 : null);
        }
        const threadId = label === "deploy-failed" ? undefined : slotOwner(db, { ...item, owner: work.owner });
        const key = JSON.stringify([item.questId, threadId]);
        const recipient = recipients.get(key) ?? { questId: item.questId, threadId, ids: [] };
        recipient.ids.push(item.id);
        recipients.set(key, recipient);
      }
      for (const [key, { questId, threadId, ids }] of recipients) {
        const link = event.url && (Buffer.byteLength(event.url) <= settings.forgeWakeTextBytes ? event.url : "Deploy link in the forge ledger.");
        const information = [line(event.environment, settings.forgeWakeTextBytes), link].filter(Boolean).join("\n");
        const recovery = label === "deploy-failed" ?
          "\nRevert PR: use git revert on a branch, plan a draft with reverts set to the original work item, then review and request a held merge.\nProduction rollback: record the exact command and its undo with the work tool's rollback action. Wait for the user's exact-act card." : "";
        enqueueWake(db, { id: `forge-deploy:${forgeDigest(deployment, key, ids)}`, questId, kind: "forge",
          foldKey: ids[0], foldMs: settings.forgeFoldSeconds * 1_000, threadId,
          event: `${label}: ${ids.join(", ")}\n${quote(information)}${recovery}` }, at);
        woke.add(questId);
      }
    }).immediate();
    // Keep exact and local matches even when a deferred comparison must be retried.
    if (comparisonError) throw comparisonError.cause;
  }
  return woke;
}
