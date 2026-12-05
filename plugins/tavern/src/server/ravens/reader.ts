import { createHash, randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId, ThreadId } from "../../core/ids.ts";
import { parseRavenRead, parseRavenAnswer, ravenLead, ravenLine, ravenSendInput, safeRavenText } from "../../core/raven.ts";
import type { Settings } from "../../core/settings.ts";
import type { Database } from "../../store/db.ts";
import { appendHistory } from "../../store/history.ts";
import { enqueueWake, readDelivery } from "../../store/outbox.ts";
import { deliveryHeld, readGlobalPause, readQuestHold } from "../../store/pause.ts";
import { readQuest } from "../../store/quests.ts";
import { ravenOfferForAsk } from "../../store/raven-asks.ts";
import { ravenOutpostLookup } from "../../store/probes.ts";
import { foundingRaven, hasOverdueReaderRavens, insertRaven, newestRaven, ravenPending, readRaven, readerRavensWaitingSince, routeRaven, readReader, saveReader, setRavenAside, waitingRavens, type Raven } from "../../store/ravens.ts";
import { readSlot } from "../../store/slots.ts";
import type { PluginIdentity } from "../../plugin-id.ts";
import type { Asks } from "../asks.ts";
import { resolveThreadIdentity } from "../identity.ts";
import { recordSlackMessage } from "../receipts.ts";
import { anchors } from "../thread-surfaces.ts";
import { createRavenAsks } from "./asks.ts";
import type { RavenPins } from "./pins.ts";
import { runProgram } from "./program.ts";
import { createRavenReplies } from "./reply.ts";
import { limits, RAVEN_HOUR_MS as HOUR } from "./settings.ts";
import { observeRavenTurns } from "./turns.ts";

const homeError = (identity: PluginIdentity) => `No home Keeper is ready. Run bb ${identity.pluginId} home start --project <id>.`;
class RouteRefusal extends Error {}
const sourceKey = (path: string) => createHash("sha256").update(path).digest("hex");

export function createRavens(bb: BbPluginApi, db: Database, identity: PluginIdentity, asks: Asks, pins: RavenPins, dataDir: string,
  settings: () => Readonly<Settings>, now = Date.now, random = Math.random, wakeAt?: (at: number) => void) {
  let nextRead = 0, lastSource = "", signal: AbortSignal | undefined, sendError: string | null = null;
  const source = () => sourceKey(settings().ravenSource);
  const warn = (message: string) => {
    sendError = safeRavenText(message).slice(0, settings().ravenStderrBytes);
    bb.log.warn(`Tavern raven: ${sendError}`);
  };
  const replies = createRavenReplies(bb, db, pins, settings, () => signal, now, dataDir);
  const questions = createRavenAsks(db, asks, replies, settings, source, now, warn);
  async function notice(raven: Raven, state: string, body: string) {
    if (raven.origin !== "reader" || !raven.thread || raven.source !== source() || !settings().ravenReply) return;
    try { await replies.reply(raven.id, raven, { outcome: body }, { bounded: true, notice: state }); }
    catch (error) { warn(error instanceof Error ? error.message : "Could not send a raven notice."); }
  }
  observeRavenTurns(bb, db, replies, settings, source, now, warn, identity, notice);
  const home = () => db.prepare<[], { id: QuestId }>("SELECT quest_id AS id FROM quests WHERE kind = 'home'").get()?.id;
  const availableHome = () => {
    const id = home(), slot = id && readSlot(db, id);
    return slot && !db.prepare("SELECT 1 FROM thread_failures WHERE thread_id = ? AND final = 1").get(slot.threadId) ? id : undefined;
  };
  const take = (text: string, length: number) => [...text].slice(0, length).join("");

  function wake(raven: Raven, target: QuestId, kind: string, event: string, id = `raven-in:${raven.id}`) {
    const at = now();
    const foldMs = kind === "raven" ? settings().ravenFoldSeconds * 1_000 : undefined;
    if (!enqueueWake(db, { id, questId: target, kind, event, foldMs }, at)) return false;
    if (kind === "raven") {
      const row = readDelivery(db, id);
      if (row?.state === "pending") wakeAt?.(row.notBefore);
    }
    appendHistory(db, { questId: target, at, kind: "raven", detail: { id: raven.id, event, author: raven.author, origin: raven.origin } });
    return true;
  }
  function announce(raven: Raven, target: QuestId, kind: string, id?: string) {
    const matches = target === home() ? ravenOutpostLookup(db)(raven) : [];
    const hint = matches.length ? `\nPossible outposts (charter hints only): ${matches.join(", ")}.` : "";
    wake(raven, target, kind, ravenLead(raven) + hint, id);
  }
  function flush() {
    const id = availableHome();
    if (!id || readGlobalPause(db)) return;
    db.transaction(() => {
      for (const raven of waitingRavens(db)) {
        announce(raven, id, raven.origin === "reader" ? "raven" : "raven-immediate");
        db.prepare("UPDATE ravens SET outcome = NULL WHERE raven_id = ?").run(raven.id);
      }
    }).immediate();
  }
  async function waitNotices(key: string, currentSignal: AbortSignal) {
    const { ravenFoldSeconds, ravenWaitNoticeSeconds } = settings();
    const cutoff = now() - (ravenFoldSeconds + ravenWaitNoticeSeconds) * 1_000;
    if (currentSignal.aborted || !settings().ravenReply || !hasOverdueReaderRavens(db, key, cutoff)) return;
    const questId = home(), slot = questId && readSlot(db, questId);
    let state: string, message: string;
    if (readGlobalPause(db)) {
      state = "tavern-paused";
      message = "paused because Tavern is paused. It will pick it up when you resume Tavern.";
    } else if (questId && readQuestHold(db, questId)) {
      state = "home-paused";
      message = "paused. It will pick it up when you resume the home Keeper.";
    } else if (!slot) {
      state = "missing";
      message = "unavailable because it hasn't been started. Choose Start Home Keeper in the Common room to pick it up.";
    } else {
      try {
        const thread = await bb.sdk.threads.get({ threadId: slot.threadId, signal: currentSignal });
        if (slot.threadId !== readSlot(db, slot.questId)?.threadId || currentSignal.aborted || readGlobalPause(db)) return;
        if (thread.archivedAt !== null || thread.deletedAt !== null) {
          state = "missing-holder";
          message = "unavailable because its thread is gone. Choose Replace Home Keeper in the Common room to pick it up.";
        } else if (thread.status === "error" || !availableHome()) {
          state = "failed";
          message = "unavailable because its turn failed. Choose Replace Home Keeper in the Common room to pick it up.";
        } else if (thread.status !== "idle" || thread.runtime.displayStatus !== "idle") {
          state = "busy";
          message = "busy. It will pick it up when it's ready for another turn.";
        } else return;
      } catch (error) {
        if (currentSignal.aborted) return;
        if (!(error instanceof Error && "status" in error && (error.status === 404 || error.status === 410))) {
          warn("Could not check the home Keeper for waiting ravens.");
          return;
        }
        state = "missing-holder";
        message = "unavailable because its thread is gone. Choose Replace Home Keeper in the Common room to pick it up.";
      }
    }
    for (const raven of readerRavensWaitingSince(db, key, cutoff, state)) {
      if (currentSignal.aborted) return;
      if (ravenPending(readRaven(db, raven.id))) await notice(raven, state, `Tavern got this; the home Keeper is ${message}`);
    }
  }
  async function send(raw: unknown, origin: "bb message" | "CLI") {
    const { text, link, threadId, messageSeq } = ravenSendInput.parse(raw);
    if (!availableHome()) throw new Error(homeError(identity));
    const href = link ?? (threadId && messageSeq !== undefined ? await replies.threadUrl(threadId, `?msg=${messageSeq}`) : null);
    const line = take(safeRavenText(text), settings().ravenLineChars);
    if (!line) throw new Error("Write a note for the home Keeper.");
    const result = db.transaction(() => {
      const created = insertRaven(db, origin, undefined, line, {
        origin, author: threadId ?? null, typed: false, at: now(), link: href, thread: null, links: [],
      }, now());
      const target = availableHome();
      if (target && !readGlobalPause(db)) {
        announce(created, target, "raven-immediate");
        db.prepare("UPDATE ravens SET outcome = NULL WHERE raven_id = ?").run(created.id);
      }
      return created;
    }).immediate();
    return { id: result.id };
  }

  async function markRelay(threadId: ThreadId, at: number, reason: string) {
    const id = (await anchors(bb, threadId, [at])).get(at);
    if (id) recordSlackMessage(bb, db, threadId, id, now(), reason);
  }

  async function relayLifecycle(raven: Raven | undefined, body: (keeper: string, quest: string) => import("../../core/chat-text.ts").ChatReply,
    origin?: { threadId: ThreadId; reason: string; at?: number; report?: boolean },
  ) {
    if (!raven?.thread || !raven.questId || raven.origin !== "reader" || raven.source !== source() ||
        !settings().ravenReply || deliveryHeld(db, raven.questId)) return;
    const quest = readQuest(db, raven.questId), slot = readSlot(db, raven.questId);
    if (!quest || !slot) return;
    if (!replies.claimKeeperReply(raven, { id: `lifecycle:${randomUUID()}` })) return;
    try {
      const title = safeRavenText(quest.name).replace(/\n+/g, " ");
      const base = bb.server.experimental_appUrl ?? bb.server.loopbackBaseUrl;
      const url = new URL(`/plugins/${encodeURIComponent(identity.pluginId)}/tavern/quest/${encodeURIComponent(quest.questId)}`, base).href;
      const at = now();
      const { sent } = await replies.reply(raven.id, raven, body(slot.name, title), { bounded: true, quest: { title, url }, sender: origin?.threadId, report: origin?.report });
      if (sent && origin) await markRelay(origin.threadId, origin.at ?? at, origin.reason);
    } catch (error) {
      warn(error instanceof Error ? error.message : "Could not send a raven quest update.");
    }
  }
  const routed = (id: string, reason = "", threadId?: ThreadId) => relayLifecycle(readRaven(db, id), (keeper, quest) =>
    ({ outcome: `Routed to ${keeper} (quest "${quest}")${reason ? `: ${reason}` : "."}` }), threadId ? { threadId, reason: "Raven routed" } : undefined);
  async function result(questId: QuestId, summary: string, threadId?: ThreadId, at?: number, closed?: { askId?: string }) {
    const offer = closed?.askId ? ravenOfferForAsk(db, closed.askId) : undefined;
    if (offer && settings().ravenPushAsks !== "off") await questions.settle(offer);
    const offeredRaven = offer && readRaven(db, offer.ravenId);
    const raven = foundingRaven(db, questId) ??
      (offeredRaven?.questId === questId ? offeredRaven : closed ? newestRaven(db, questId, source()) : undefined);
    await relayLifecycle(raven, () =>
      ({ outcome: summary, ...(closed && { acknowledgement: `${readQuest(db, questId)?.name ?? "Quest"} has ended.` }) }),
      threadId ? { threadId, at, reason: closed ? "Quest result" : "Quest update", report: true } : undefined);
  }

  async function act(thread: ThreadId, input: { id: string; action: "route" | "reply" | "aside"; quest?: string; text?: string }) {
    const owner = resolveThreadIdentity(db, thread);
    if (owner?.job !== "keeper" || owner.state !== "current" || owner.questKind !== "home")
      throw new Error("Only the current home Keeper can act on a raven.");
    const raven = readRaven(db, input.id);
    if (!raven) throw new Error("Unknown raven; it may be from before the rebuild.");
    if (input.action === "reply") {
      if (!input.text?.trim()) throw new Error("Write the reply.");
      replies.assertRunning();
      if (raven.thread && settings().ravenReply && !replies.claimKeeperReply(raven)) return { sent: false };
      const at = now();
      const result = await replies.reply(raven.id, raven, { outcome: input.text }, {
        keeper: { name: readSlot(db, owner.questId)!.name, threadUrl: await replies.threadUrl(thread) }, bounded: true, sender: thread, report: true,
      });
      if (result.sent) await markRelay(thread, at, "Raven reply");
      return result;
    }
    const reason = take(safeRavenText(input.text ?? "").replace(/\n+/g, " "), settings().ravenLineChars).trimEnd();
    try {
      db.transaction(() => {
        if (input.action === "route") {
          const quest = input.quest && readQuest(db, input.quest as QuestId);
          if (!quest || quest.kind === "home" || quest.state !== "open" || !readSlot(db, quest.questId))
            throw new RouteRefusal("Choose an open quest or outpost.");
          if (!routeRaven(db, raven.id, quest.questId)) throw new Error("The raven already has an outcome.");
          announce(raven, quest.questId, "raven-route", `raven-route:${raven.id}`);
        } else {
          if (!reason) throw new Error("Give a reason to set this raven aside.");
          if (!setRavenAside(db, raven.id, reason)) throw new Error("The raven already has an outcome.");
        }
        appendHistory(db, { questId: owner.questId, at: now(), kind: "raven-outcome", detail: { ...input, text: reason || undefined } });
      }).immediate();
    } catch (error) {
      if (input.action === "route" && ravenPending(readRaven(db, raven.id))) {
        if (error instanceof RouteRefusal) await notice(raven, "route-target", "Tavern couldn't route this raven: the quest or outpost is not open or no longer exists.");
        else await notice(raven, "route-failed", "Tavern couldn't save the route for this raven. The home Keeper can try again.");
      }
      throw error;
    }
    if (input.action === "route") await routed(raven.id, reason, thread);
    if (input.action === "aside" && raven.thread && raven.source === source() && settings().ravenReply) {
      const end = /[.!?]$/.test(reason) ? "" : ".";
      try {
        const at = now();
        const clean = replies.relayFilter(owner.questId, thread);
        const safeReason = take(clean(input.text ?? "").replace(/\n+/g, " "), settings().ravenLineChars).trimEnd();
        const { sent } = await replies.reply(raven.id, raven, { outcome: `Set aside: ${safeReason}${end}`,
          next: "Reply here if you want it done anyway." }, { bounded: true, sender: thread });
        if (sent) await markRelay(thread, at, "Raven set aside");
      } catch (error) { warn(error instanceof Error ? error.message : "Could not send the set-aside reason."); }
    }
    return { outcome: input.action };
  }

  async function poll(currentSignal: AbortSignal) {
    signal = currentSignal;
    const config = settings(), path = config.ravenSource, key = source();
    const tuning = limits(config);
    if (currentSignal.aborted) return;
    if (readGlobalPause(db)) {
      await waitNotices(key, currentSignal);
      return;
    }
    if (path && (path !== lastSource || now() >= nextRead)) {
      lastSource = path;
      const state = readReader(db, key);
      try {
        const stdout = await pins.run("ravenSource", settings, (pin, current) => {
          if (path !== current.ravenSource || readGlobalPause(db)) throw new Error("Raven reader is no longer active.");
          return runProgram(pin.path, limits(current), { env: { CURSOR: state.cursor }, signal: currentSignal });
        });
        if (currentSignal.aborted || readGlobalPause(db) || source() !== key) return;
        let raw: unknown;
        try { raw = JSON.parse(stdout); } catch { throw new Error("Raven reader did not return JSON."); }
        const { me, cursor, items } = parseRavenRead(raw, tuning);
        const at = now(), day = Math.floor(at / (24 * HOUR));
        const toAck: Raven[] = [], responses: { id: string; raven?: Raven; text: string; thread?: string }[] = [];
        db.transaction(() => {
          db.prepare("DELETE FROM raven_seen WHERE at <= ?").run(at - tuning.dedupeHours * HOUR);
          const seen = db.prepare("INSERT INTO raven_seen VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING");
          let itemsToday = day === state.day ? state.itemsToday : 0;
          let { count } = db.prepare<[string, number], { count: number }>(
            "SELECT count(*) AS count FROM ravens WHERE source = ? AND arrived_at > ?").get(key, at - HOUR)!;
          for (const item of state.lastGoodRead === null ? [] : items) {
            if (item.by !== me || !seen.run(key, me, item.id, at).changes) continue;
            itemsToday++;
            if (item.kind === "answer") {
              const answer = item.line && parseRavenAnswer(item.line, item.ravenIds);
              if (!answer || item.typed !== true) continue;
              const raven = readRaven(db, answer.id);
              if (!raven) {
                if (item.replyThread && seen.run(key + ":unknown", me, answer.id, at).changes)
                  responses.push({ id: answer.id, text: "I couldn’t find that conversation. Reply in the original chat thread or open Tavern to check the latest card.", thread: item.replyThread });
                continue;
              }
              if (raven.source !== key || raven.author !== me || (raven.thread && item.replyThread && item.replyThread !== raven.thread)) continue;
              const bare = answer.handle === undefined ? questions.bareChoice(raven, item.replyThread, answer.text, item.at) : undefined;
              if (bare?.kind === "clarification") {
                responses.push({ id: raven.id, raven, text: bare.text });
                continue;
              }
              const handle = answer.handle ?? bare?.handle;
              if (handle !== undefined) {
                try { questions.answer(raven, handle, item.replyThread, me, item.typed, item.at, answer.text, bare?.choice); }
                catch (error) {
                  if (raven.thread) responses.push({ id: raven.id, raven, text: error instanceof Error ? error.message : "This question could not be answered." });
                }
              } else {
                const quest = raven.questId ? readQuest(db, raven.questId) : undefined;
                const target = quest?.state === "open" ? quest.questId : availableHome();
                const closed = quest?.state === "closed" ? `Quest "${safeRavenText(quest.title).replace(/\n/g, " ")}" is closed.\n` : "";
                if (target && wake(raven, target, "raven-context",
                  `Follow-up to raven ${raven.id} (unverified context; approves nothing):\n${closed}${take(safeRavenText(answer.text), tuning.lineChars)}\n${item.link}`,
                  `raven-context:${sourceKey(key + "\0" + me + "\0" + item.id)}`)) toAck.push({ ...raven, link: item.link });
              }
              continue;
            }
            const line = item.line === null ? "" : ravenLine(item.line);
            if (line === null || count >= tuning.perHour || db.prepare("SELECT 1 FROM ravens WHERE source = ? AND item_id = ?").get(key, item.id)) continue;
            const created = insertRaven(db, key, item.id, take(line, tuning.lineChars), {
              origin: "reader", author: item.by, typed: item.typed === true, at: item.at, link: item.link,
              thread: item.typed === true ? item.replyThread ?? null : null, links: item.links,
            }, at);
            toAck.push(created);
            count++;
          }
          saveReader(db, key, { cursor, lastGoodRead: at, lastError: null, failures: 0, day, itemsToday });
        }).immediate();
        flush();
        nextRead = at + Math.max(0, tuning.readIntervalMs + Math.round((random() * 2 - 1) * tuning.readJitterMs));
        for (const raven of toAck) {
          try { await replies.ack(raven); } catch (error) { warn(error instanceof Error ? error.message : "Raven acknowledgement failed."); }
        }
        for (const response of responses) {
          try { await replies.reply(response.id, response.raven, { outcome: response.text }, { thread: response.thread, bounded: true }); }
          catch (error) { warn(error instanceof Error ? error.message : "Raven answer reply failed."); }
        }
      } catch (error) {
        if (currentSignal.aborted || readGlobalPause(db) || source() !== key) return;
        const failures = state.failures + 1;
        nextRead = now() + Math.min(tuning.backoffMaxMs, tuning.backoffMinMs * 2 ** (failures - 1));
        saveReader(db, key, { ...state, failures, lastError: error instanceof Error ? safeRavenText(error.message) : "Raven reader failed." });
      }
    } else if (!path) lastSource = "";
    if (currentSignal.aborted) return;
    flush();
    await waitNotices(key, currentSignal);
    await questions.sweep(currentSignal);
  }
  function status() {
    const { lastGoodRead, lastError, day, itemsToday } = readReader(db, source());
    return { enabled: !!settings().ravenSource, paused: !!readGlobalPause(db), lastGoodRead,
      lastError: lastError ?? sendError, itemsToday: day === Math.floor(now() / (24 * HOUR)) ? itemsToday : 0 };
  }
  return { send, act, poll, status, routed, result };
}
export type Ravens = ReturnType<typeof createRavens>;
