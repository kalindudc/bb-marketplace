import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Settings } from "../../core/settings.ts";
import { formatChatText } from "../../core/chat-text.ts";
import { cleanRavenText, ravenReply, safeRavenText, type RavenOffer } from "../../core/raven.ts";
import { grantDirectory, readGuardRecords } from "../../guard/grants-file.ts";
import type { QuestId, ThreadId } from "../../core/ids.ts";
import { isHeld, type HeldMatch } from "../../core/held-acts.ts";
import { exact } from "../guard/card-reply.ts";
import type { Database } from "../../store/db.ts";
import { readAsk } from "../../store/asks.ts";
import { ravenOfferForAsk } from "../../store/raven-asks.ts";
import { readQuest } from "../../store/quests.ts";
import { resolveThreadIdentity } from "../identity.ts";
import { readGlobalPause } from "../../store/pause.ts";
import type { Raven } from "../../store/ravens.ts";
import { readSlot } from "../../store/slots.ts";
import { appendHistory } from "../../store/history.ts";
import type { RavenPins } from "./pins.ts";
import { runProgram } from "./program.ts";
import { limits, RAVEN_HOUR_MS } from "./settings.ts";

export function createRavenReplies(bb: BbPluginApi, db: Database, pins: RavenPins,
  settings: () => Readonly<Settings>, signal: () => AbortSignal | undefined, now: () => number, dataDir: string) {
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
  function chatText(raw: string, thread?: string | null) {
    return formatChatText(raw, id => {
      if (id.startsWith("qst_")) return readQuest(db, id as QuestId)?.title;
      if (id.startsWith("thr_")) return threadName.get(id, id);
      const ask = readAsk(db, id);
      if (!ask) return;
      const offer = ravenOfferForAsk(db, id);
      return offer && offer.handle > 0 && offer.thread === thread ? `card ${offer.handle}` : ask.question;
    });
  }
  async function reply(id: string, raven: Raven | undefined, body: string, options: {
    thread?: string; cardUrl?: string | null; asks?: RavenOffer[]; push?: "new" | "updated"; keeper?: { name: string; threadUrl: string | null };
    bounded?: boolean; quest?: { title: string; url: string }; sender?: ThreadId; notice?: string;
  } = {}) {
    if (!options.notice) assertRunning();
    const slot = raven?.questId ? readSlot(db, raven.questId) : undefined;
    const senderQuest = options.sender ? resolveThreadIdentity(db, options.sender)?.questId : undefined;
    const filter = relayFilter(raven?.questId ?? senderQuest, options.sender);
    const clean = (text: string) => filter(chatText(filter(text), options.thread ?? raven?.thread));
    const origin = options.keeper ?? { name: slot?.name ?? "Tavern", threadUrl: null };
    const keeper = { name: clean(origin.name), threadUrl: origin.threadUrl && filter(origin.threadUrl) };
    const asks = options.asks?.map(ask => ({
      ...ask, question: clean(ask.question), why: clean(ask.why),
      options: ask.options.map(option => ({ ...option, label: clean(option.label), detail: clean(option.detail) })),
    }));
    const cardUrl = options.cardUrl ? filter(options.cardUrl) : keeper.threadUrl;
    const quest = options.quest && { title: clean(options.quest.title), url: filter(options.quest.url) };
    const format = (text: string) => ravenReply(id, keeper, text, cardUrl, asks, options.push, quest);
    const text = clean(body);
    if (!text && !asks?.length) return { sent: false };
    const bounded = (limit: number) => {
      const room = limit - format("").text.length;
      if (!options.bounded || text.length <= room) return format(text);
      return format(room <= 0 ? "" : text.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…");
    };
    let payload = bounded(settings().ravenReplyChars);
    const thread = options.thread ?? raven?.thread;
    try {
      if (!settings().ravenReply || (raven && raven.origin !== "reader")) return { sent: false };
      if (options.notice && (!raven || !thread || !claimNotice.run(raven.id, options.notice).changes)) return { sent: false };
      await pins.run("ravenReply", settings, (pin, current) => {
        if (!options.notice) assertRunning();
        if (options.bounded) payload = bounded(current.ravenReplyChars);
        if (payload.text.length > current.ravenReplyChars) throw new Error("Raven reply exceeds the adapter’s text limit.");
        return runProgram(pin.path, limits(current), {
          env: { ID: id, ...(thread && { THREAD: thread }) }, text: pin.structured ? JSON.stringify(payload) : payload.text, signal: signal(),
        });
      });
      return { sent: true };
    } finally {
      if (raven?.questId && !options.notice) appendHistory(db, { questId: raven.questId, at: now(), kind: "raven-reply", detail: { id, body: payload.body, push: options.push } });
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
