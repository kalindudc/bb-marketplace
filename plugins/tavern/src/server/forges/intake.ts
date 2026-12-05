import { forgeDigest, type ForgeDeploy, type ForgeEvent, type ForgePage } from "../../core/forge-events.ts";
import { cleanRavenText } from "../../core/raven.ts";
import type { Settings } from "../../core/settings.ts";
import { withinBytes } from "../../core/text.ts";
import type { WorkState } from "../../core/work.ts";
import type { Database } from "../../store/db.ts";
import { saveItemWatch, type WatchedItem } from "../../store/forge-events.ts";
import { appendHistory } from "../../store/history.ts";
import { enqueueWake } from "../../store/outbox.ts";
import { deliveryHeld } from "../../store/pause.ts";
import { readQuest } from "../../store/quests.ts";
import { recordWakeFact } from "../../store/wakes.ts";
import { applyWorkFact, readWork } from "../../store/work.ts";
import { readWorker } from "../../store/workers.ts";
import { memberFailed } from "../wakes.ts";

type Observation = ForgeEvent | ForgeDeploy;
const deployment = (event: Observation): event is ForgeDeploy => "environment" in event;
const clean = (text: string, bytes: number) => withinBytes(cleanRavenText(text), bytes);
const line = (text: string, bytes: number) => clean(text, bytes).replace(/\n/g, " ");
const quote = (text: string) => text.split("\n").map(value => `> ${value}`).join("\n");

function signal(event: Observation): string | undefined {
  if (deployment(event)) {
    if (event.state === "success") return "deploy-succeeded";
    if (event.state === "failure" || event.state === "error") return "deploy-failed";
    return;
  }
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

function slotOwner(db: Database, item: WatchedItem) {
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

const chronological = <T extends Observation>(rows: readonly T[]) => [...rows].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

export function intake(db: Database, item: WatchedItem, page: ForgePage<Observation>, kind: "watch" | "deploys",
  snapshot: boolean, at: number, settings: Readonly<Settings>, next: (active: boolean) => number) {
  const { questId, id } = item;
  db.transaction(() => {
    const current = readWork(db, questId, id);
    if (deliveryHeld(db, questId) || readQuest(db, questId)?.state !== "open" ||
        current?.forge !== item.forge || current.url !== item.url || current.state === "reverted") return;
    item = { ...item, owner: current.owner, revision: item.revision + 1 };
    const watch = kind === "watch";
    const rows = watch ? observations(item, page.events.filter((event): event is ForgeEvent => !deployment(event) &&
      event.change === item.url && (current.kind === "pr" || event.kind === "state")), snapshot)
      : chronological(page.events.filter((event): event is ForgeDeploy => deployment(event) && event.sha === item.mergeCommit && (!event.change || event.change === item.url)));
    const insert = db.prepare(`INSERT INTO forge_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`);
    let state: WorkState = current.state;
    if (snapshot && (watch ? item.cursor : item.deployCursor) === page.cursor) {
      saveItemWatch(db, { ...item, [watch ? "nextWatch" : "nextDeploy"]: next(!!item.active) });
      return;
    }
    let woke = false;
    const last = (kind: ForgeEvent["kind"]) => page.events.filter((event): event is ForgeEvent =>
      !deployment(event) && event.kind === kind && event.change === item.url).at(-1);
    const merge = snapshot && watch ? last("merge-state") : undefined;
    let decision: WorkState | undefined;
    let queue: WorkState | undefined;
    for (const event of rows) {
      const isDeploy = deployment(event);
      const eventAt = Date.parse(event.at);
      const actor = !isDeploy ? line(event.actor, settings.forgeEventTextBytes) : "";
      const own = !!actor && actor === page.viewer && !isDeploy &&
        (event.kind === "review" || event.kind === "comment" || event.kind === "thread");
      const wakeKind = signal(event);
      const label = wakeKind ?? (isDeploy ? `deploy-${event.state}` : `${event.kind}${event.state ? `-${event.state}` : ""}`);
      const text = clean(isDeploy ? event.environment : event.text ?? event.check ?? "", settings.forgeEventTextBytes);
      const shouldWake = !!wakeKind && !own && (!watch || current.kind === "pr");
      const summary = line(text, settings.forgeWakeTextBytes);
      if (!insert.run(questId, id, event.id, label, at, eventAt, actor, summary, text && withinBytes(quote(text), settings.forgeEventTextBytes), Number(shouldWake)).changes) continue;
      appendHistory(db, { questId, at, kind: "forge-event", detail: { id, event: label, woke: shouldWake } });
      if (!own) {
        recordWakeFact(db, questId, { kind: "forge", item: id, is: label }, at);
        if (!isDeploy && event.kind === "review" && label !== "review") recordWakeFact(db, questId, { kind: "forge", item: id, is: "review" }, at);
      }
      if (shouldWake) {
        const information = [
          actor && `Actor: ${line(actor, settings.forgeWakeTextBytes)}.`,
          clean(text, settings.forgeWakeTextBytes),
        ].filter(Boolean).join("\n");
        enqueueWake(db, { id: `forge:${forgeDigest(questId, id, event.id)}`, questId, kind: "forge", foldKey: id, foldMs: settings.forgeFoldSeconds * 1_000,
          threadId: wakeKind === "merge-ready" ? undefined : slotOwner(db, item),
          event: `${label}${information ? "\n" + quote(information) : ""}` }, at);
        woke = true;
      }
      if (isDeploy) continue;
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
    if (watch && current.kind === "pr" && state !== "draft" && item.terminalAt === null) {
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
    if (!watch && rows.length) {
      const latest = rows.at(-1) as ForgeDeploy;
      if (latest.state === "success" || latest.state === "failure" || latest.state === "error") {
        state = latest.state === "success" ? "deployed" : "deploy-failed";
        item.deploySettled = 1;
      }
    }
    applyWorkFact(db, questId, id, state, at, settings.trackUnblockWakes);
    if (watch) {
      item.cursor = page.cursor;
      item.nextWatch = next(woke || !!item.active);
    } else {
      item.deployCursor = page.cursor;
      item.nextDeploy = next(woke || !!item.active);
    }
    saveItemWatch(db, item);
  }).immediate();
}
