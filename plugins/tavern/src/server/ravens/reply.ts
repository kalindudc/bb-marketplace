import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Settings } from "../../core/settings.ts";
import type { SlackStatus } from "../../core/status.ts";
import { formatChatText, type ChatReply } from "../../core/chat-text.ts";
import { cleanRavenText, ravenReply, safeRavenText, type RavenOffer } from "../../core/raven.ts";
import { grantDirectory, readGuardRecords } from "../../guard/grants-file.ts";
import type { QuestId, ThreadId } from "../../core/ids.ts";
import { isHeld, type HeldMatch } from "../../core/held-acts.ts";
import { exact } from "../guard/card-reply.ts";
import type { Database } from "../../store/db.ts";
import { readAsk } from "../../store/asks.ts";
import { ravenOfferForAsk } from "../../store/raven-asks.ts";
import { displayName } from "../../store/quests.ts";
import { resolveThreadIdentity } from "../identity.ts";
import { deliveryHeld, readGlobalPause } from "../../store/pause.ts";
import { finishOwedAttempt, owedForRaven, retryAt, startOwedAttempt } from "../../store/raven-owed.ts";
import type { Raven } from "../../store/ravens.ts";
import { readSlot } from "../../store/slots.ts";
import { appendHistory, updateHistoryDetail } from "../../store/history.ts";
import type { RavenPins } from "./pins.ts";
import { ProgramUnconfirmed, runProgram } from "./program.ts";
import { limits, RAVEN_HOUR_MS } from "./settings.ts";

type ReplyOptions = {
  thread?: string; cardUrl?: string | null; asks?: RavenOffer[]; push?: "new" | "updated"; keeper?: { name: string; threadUrl: string | null };
  bounded?: boolean; quest?: { title: string; url: string }; sender?: ThreadId; notice?: string; report?: boolean;
  owed?: { itemId: string } | { deliveryId: string } | { first: true };
  fallback?: boolean; keeperReply?: boolean; heldFor?: QuestId;
  status?: { current: () => boolean; delivered: (result: SlackStatus) => void };
};

export function createRavenReplies(bb: BbPluginApi, db: Database, pins: RavenPins,
  settings: () => Readonly<Settings>, signal: () => AbortSignal | undefined, now: () => number, dataDir: string,
  source: () => string, changed: () => void) {
  const held = db.prepare<[QuestId], string>("SELECT exact_act FROM held_acts WHERE quest_id = ?").pluck();

  function relayFilter(questId?: QuestId | null, sender?: ThreadId) {
    const commands = new Set<string>();
    const remember = (match: HeldMatch) => {
      const command = cleanRavenText(exact({ match })).trim();
      if (command) commands.add(command);
    };
    if (questId) for (const value of held.iterate(questId)) remember(JSON.parse(value));
    for (const actor of new Set([sender, questId ? readSlot(db, questId)?.threadId : undefined])) {
      if (!actor) continue;
      for (const row of readGuardRecords(grantDirectory(dataDir, actor))) {
        if (row.decision === "held" && isHeld(row.match)) remember(row.match);
      }
    }
    const longestFirst = [...commands].sort((a, b) => b.length - a.length);
    return (raw: string) => {
      let text = cleanRavenText(raw);
      for (const command of longestFirst) text = text.replaceAll(command, "a held command (see bb)");
      return safeRavenText(text
        .replace(/-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g, "[redacted]")
        .replace(/\b(?:gh[po]_[\w-]+|github_pat_[\w-]+|glpat-[\w-]+|xox[abposr]-[\w-]+|AKIA[0-9A-Z]{16})\b/g, "[redacted]")
        .replace(/\bBearer\s+[\w./+~-]{20,}=*/gi, "[redacted]"));
    };
  }
  const assertRunning = () => {
    if (readGlobalPause(db)) throw new Error("Raven commands wait while Tavern is paused.");
  };
  async function threadUrl(threadId: string, fragment = "") {
    const thread = await bb.sdk.threads.get({ threadId });
    const base = bb.server.experimental_appUrl ?? bb.server.loopbackBaseUrl;
    const project = thread.projectId ? `/projects/${encodeURIComponent(thread.projectId)}` : "";
    return new URL(`${project}/threads/${encodeURIComponent(threadId)}${fragment}`, base).href;
  }
  const claimNotice = db.prepare("INSERT INTO raven_notices VALUES (?, ?) ON CONFLICT DO NOTHING");
  const threadName = db.prepare<[ThreadId, ThreadId], string>(`
    SELECT name FROM slot_holders WHERE thread_id = ? UNION ALL SELECT name FROM workers WHERE thread_id = ?
  `).pluck();
  function replyLabel(id: string, thread?: string | null) {
    if (id.startsWith("qst_")) return displayName(db, id as QuestId);
    if (id.startsWith("thr_")) return threadName.get(id, id);
    const ask = readAsk(db, id);
    if (!ask) return;
    const offer = ravenOfferForAsk(db, id);
    return offer && offer.handle > 0 && offer.thread === thread ? `card ${offer.handle}` : ask.question;
  }
  const sends = new Map<string, Promise<unknown>>();
  function reply(id: string, raven: Raven | undefined, body: ChatReply, options: ReplyOptions = {}) {
    if (!raven?.thread) return deliver(id, raven, body, options);
    // A tick, a Keeper and an idle relay can all try to answer the same item.
    const previous = sends.get(id) ?? Promise.resolve();
    const send = previous.catch(() => {}).then(() => deliver(id, raven, body, options));
    sends.set(id, send);
    return send.finally(() => { if (sends.get(id) === send) sends.delete(id); });
  }

  async function deliver(id: string, raven: Raven | undefined, reply: ChatReply, options: ReplyOptions) {
    const defer = { sent: false };
    const scope = options.owed;
    // A progress update is not an answer to an outstanding raven.
    const related = !options.status && raven?.thread && (!options.thread || options.thread === raven.thread)
      ? owedForRaven(db, id).filter(row => !scope ? !row.response
        : "itemId" in scope ? row.itemId === scope.itemId
        : "deliveryId" in scope ? row.deliveryId === scope.deliveryId : row.kind === "arrival")
      : [];
    const matches = scope && "deliveryId" in scope ? related.slice(-1) : related;
    if (scope && matches.some(row => row.failedAt !== null ||
      (row.settledBy === "fallback" && (!("first" in scope) || row.fallbackOutcome === raven?.outcome)) ||
      (options.keeperReply && row.kind === "follow-up" && row.settledAt !== null))) return defer;
    const pending = matches.filter(row => row.settledAt === null && row.failedAt === null);
    const rows = scope ? pending.filter(row => retryAt(row, limits(settings())) <= now()) : pending;
    if (!rows.length && (options.fallback || (scope && pending.length))) return defer;
    const senderQuest = options.sender ? resolveThreadIdentity(db, options.sender)?.questId : undefined;
    const targets = new Set([options.heldFor, senderQuest, ...rows.map(row => row.target)]);
    if (!rows.length || rows.some(row => row.kind === "arrival")) targets.add(raven?.questId);
    const blocked = () => signal()?.aborted || !!readGlobalPause(db) || (options.status && !options.status.current()) ||
      (raven?.origin === "reader" && raven.source !== source()) ||
      [...targets].some(target => target && deliveryHeld(db, target));
    if (blocked()) return defer;
    const slot = raven?.questId ? readSlot(db, raven.questId) : undefined;
    const filter = relayFilter(raven?.questId ?? senderQuest, options.sender);
    const thread = options.thread ?? raven?.thread;
    const label = (id: string) => replyLabel(id, thread);
    const clean = (text: string) => filter(formatChatText(filter(text), label));
    const origin = options.keeper ?? { name: slot?.name ?? "Tavern", threadUrl: null };
    const keeper = { name: clean(origin.name), threadUrl: origin.threadUrl && filter(origin.threadUrl) };
    const asks = options.asks?.map(ask => ({
      ...ask, question: clean(ask.question), why: clean(ask.why),
      options: ask.options.map(option => ({ ...option, label: clean(option.label), detail: clean(option.detail) })),
    }));
    const cardUrl = options.cardUrl ? filter(options.cardUrl) : keeper.threadUrl;
    const quest = options.quest && { title: clean(options.quest.title), url: filter(options.quest.url) };
    const format = (text: string) => ravenReply(id, keeper, text, cardUrl, asks, options.push, quest);
    const acknowledgement = reply.acknowledgement && clean(reply.acknowledgement);
    const next = reply.next && clean(reply.next);
    const outcome = clean(reply.outcome);
    const render = (outcome: string) => [acknowledgement, outcome, next].filter(Boolean).join("\n");
    const text = render(outcome);
    if (!text && !asks?.length) return { sent: false };
    const bounded = (limit: number) => {
      const payload = format(text);
      if (!options.bounded || payload.text.length <= limit) return payload;
      // The candidate includes the sender separator and newlines, which are absent with an empty outcome.
      const room = limit - (format(render("…")).text.length - 1);
      return format(render(room <= 0 ? "" : outcome.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…"));
    };
    let payload = bounded(settings().ravenReplyChars);
    if (!settings().ravenReply || (raven && raven.origin !== "reader")) return { sent: false };
    const questId = rows.find(row => row.target)?.target ?? raven?.questId ?? senderQuest;
    if (options.notice && (!raven || !thread || !claimNotice.run(raven.id, options.notice).changes)) return defer;
    const history = (delivery: "attempted" | "sent" | "failed" | "unconfirmed") => ({ id, body: payload.body, push: options.push, delivery, report: options.report === true,
      ...(options.sender && { sender: options.sender }) });
    let attempted = false, event: number | undefined;
    const begin = () => {
      attempted = true;
      startOwedAttempt(db, rows, now());
      if (questId && !options.status) event = appendHistory(db, { questId, at: now(), kind: "raven-reply", detail: history("attempted") });
    };
    let delivery: "sent" | "failed" | "unconfirmed" = "failed";
    try {
      await pins.run("ravenReply", settings, (pin, current) => {
        if (blocked()) return Promise.resolve("");
        if (options.fallback && raven && !claimKeeperReply(raven, { id: `owed:${rows[0].itemId}:${rows[0].attempts + 1}` })) return Promise.resolve("");
        begin();
        if (options.bounded) payload = bounded(current.ravenReplyChars);
        if (payload.text.length > current.ravenReplyChars) throw new Error("Raven reply exceeds the adapter’s text limit.");
        return runProgram(pin.path, limits(current), {
          env: { ID: id, ...(thread && { THREAD: thread }) }, text: pin.structured ? JSON.stringify(payload) : payload.text, signal: signal(),
        });
      });
      if (!attempted) return defer;
      delivery = "sent";
      finishOwedAttempt(db, rows, now(), { by: options.fallback ? "fallback" : options.keeperReply ? "keeper" : "tavern",
        outcome: options.fallback ? raven?.outcome ?? null : null });
      return { sent: true };
    } catch (error) {
      if (!attempted) {
        if (blocked()) return defer;
        begin();
      }
      const uncertain = error instanceof ProgramUnconfirmed;
      if (uncertain) delivery = "unconfirmed";
      const reason = error instanceof Error ? filter(error.message).slice(0, settings().ravenStderrBytes) : "The reply command failed.";
      finishOwedAttempt(db, rows, now(), { error: uncertain ? `Delivery could not be confirmed. ${reason}` : reason,
        terminal: row => uncertain || row.attempts + 1 >= settings().ravenReplyAttempts });
      throw error;
    } finally {
      if (event !== undefined) updateHistoryDetail(db, event, history(delivery));
      if (attempted) options.status?.delivered(delivery);
      if (attempted && rows.length) changed();
    }
  }
  const hasExplicit = db.prepare(`SELECT 1 FROM raven_seen
    WHERE source = ? AND author = ? AND item_id LIKE 'explicit:%' AND at >= ? LIMIT 1`);
  const count = db.prepare<[string, string, number], number>(
    "SELECT count(*) FROM raven_seen WHERE source = ? AND author = ? AND at > ?").pluck();
  const remember = db.prepare("INSERT INTO raven_seen VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING");
  const claimKeeperReply = db.transaction((raven: Raven, delivery?: { id: string; startedAt?: number }) => {
    const at = now(), bucket = `${raven.source}:keeper-replies`;
    if (delivery?.startedAt !== undefined && hasExplicit.get(bucket, raven.id, delivery.startedAt)) return false;
    if (count.get(bucket, raven.id, at - RAVEN_HOUR_MS)! >= settings().ravenPerHour) return false;
    // Claim before invoking the adapter; a failed command may already have posted.
    return remember.run(bucket, raven.id, delivery?.id ?? `explicit:${randomUUID()}`, at).changes === 1;
  }).immediate;
  function ack(raven: Raven) {
    const path = settings().ravenAck;
    if (!path || !raven.link || readGlobalPause(db)) return;
    const link = raven.link;
    return pins.run("ravenAck", settings, (pin, current) => {
      assertRunning();
      return runProgram(pin.path, limits(current), { env: { ACK: "1", ID: raven.id, LINK: link }, signal: signal() });
    });
  }
  return { assertRunning, threadUrl, reply, ack, claimKeeperReply, relayFilter };
}

export type RavenReplies = ReturnType<typeof createRavenReplies>;
