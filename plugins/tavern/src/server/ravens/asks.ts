import { AskRefusal, type AnswerInput, type AskView } from "../../core/ask.ts";
import type { Settings } from "../../core/settings.ts";
import { ravenBareChoice, ravenChoice, ravenNegation, ravenReply, safeRavenText, type RavenOffer } from "../../core/raven.ts";
import type { Database } from "../../store/db.ts";
import { readAsk, readOpenAsks, requireOpenAsk } from "../../store/asks.ts";
import { offeredRavenAsks, ravenAsk, reserveRavenAsk, threadRavenAsks } from "../../store/raven-asks.ts";
import { newestRaven, readRaven, type Raven } from "../../store/ravens.ts";
import { deliveryHeld, readGlobalPause } from "../../store/pause.ts";
import { readQuest } from "../../store/quests.ts";
import { readSlot } from "../../store/slots.ts";
import type { Asks } from "../asks.ts";
import type { RavenReplies } from "./reply.ts";

function offer(ask: AskView, id: string, handle: number): RavenOffer {
  return {
    handle, kind: "plain", kindLabel: "Question", question: safeRavenText(ask.question), why: safeRavenText(ask.why), deadline: ask.defaultAt,
    options: ask.options.map(({ label, detail }, i) => ({
      id: String(i + 1), label: safeRavenText(label), detail: safeRavenText(detail), recommended: i + 1 === ask.recommendation,
    })),
    reply: `raven@tavern ${id}.${handle} ${ask.recommendation ?? 1}`,
  };
}

export function createRavenAsks(db: Database, asks: Asks, reply: RavenReplies, settings: () => Readonly<Settings>,
  source: () => string, now: () => number, warn: (message: string) => void) {
  function answer(raven: Raven, handle: number, thread: string | undefined, sender: string, typed: boolean, at: number, text: string, choice?: AnswerInput) {
    reply.assertRunning();
    const row = ravenAsk(db, raven.id, handle);
    if (!typed || sender !== raven.author) throw new AskRefusal("Only your own typed reply can answer an ask.");
    if (raven.source !== source() || !row || row.sentAt === null || (thread && row.thread !== thread) || at <= row.sentAt)
      throw new AskRefusal("That reply does not name a current offer sent before it. Check the latest number.");
    const ask = requireOpenAsk(db, row.askId, row.version);
    if (ask.heldActId || ask.questId !== raven.questId) throw new AskRefusal("This ask needs you in bb.");
    if (row.closed) throw new AskRefusal("That offer is closed. Check the latest number.");
    if (readQuest(db, ask.questId)?.state !== "open") throw new AskRefusal("The quest closed.");
    if (settings().ravenPushAsks === "off") throw new AskRefusal("Raven questions are turned off. Answer in bb.");
    if (!text.trim()) throw new AskRefusal("Write an option or answer in your own words after the number.");
    if (Buffer.byteLength(text) > settings().askTextBytes) throw new AskRefusal("Shorten the answer or use bb.");
    if (ravenNegation(text)) throw new AskRefusal("Which option did you mean? Reply with the number.");
    return asks.answer(ask.id, ask.version, choice ?? ravenChoice(text, ask.options), "slack");
  }

  function bareChoice(raven: Raven, thread: string | undefined, text: string, at: number) {
    if (!thread || thread !== raven.thread || !raven.questId) return;
    const offers = threadRavenAsks(db, raven.id, thread);
    if (!offers.length) return;
    const open = new Map(readOpenAsks(db, raven.questId).map(ask => [ask.id, ask]));
    const candidates = offers.flatMap(row => {
      const ask = open.get(row.askId);
      return ask?.version === row.version ? [{ row, ask }] : [];
    });
    if (candidates.length > 1) {
      if (settings().ravenPushAsks === "off" || !candidates.some(({ ask }) => ravenBareChoice(text, ask.options, !!ask.effect))) return;
      return { kind: "clarification" as const, text: `More than one question is open. Reply with raven@tavern ${raven.id}.<ask number> <option>.` };
    }
    const sent = candidates.length ? [] : offers.filter(row => row.sentAt !== null);
    // Keep a sole settled offer identifiable for the existing refusal.
    const row = candidates[0]?.row ?? (sent.length === 1 ? sent[0] : undefined);
    if (!row || row.sentAt === null) return;
    const ask = candidates[0]?.ask ?? readAsk(db, row.askId);
    if (!ask) return;
    const choice = ravenBareChoice(text, ask.options, !!ask.effect);
    if (!choice) return;
    // Pass held cards through the refusal path, never through option application.
    if (ask.heldActId || choice.action === "option") return { kind: "selection" as const, handle: row.handle, choice: choice.action === "option" ? choice : undefined };
    if (row.closed || ask.answer || ask.withdrawnReason || at <= row.sentAt ||
      settings().ravenPushAsks === "off" || readQuest(db, ask.questId)?.state !== "open") return;
    const options = ask.options.map(({ label }, i) => `${i + 1} ${safeRavenText(label).replace(/\n/g, " ")}`);
    return { kind: "clarification" as const, text: `Which one: ${options.slice(0, -1).join(", ")}, or ${options.at(-1)}? Reply with the number.` };
  }

  async function sweep(signal?: AbortSignal) {
    const ready = () => !signal?.aborted && !readGlobalPause(db) && settings().ravenPushAsks === "raven-quests" && settings().ravenReply;
    if (!ready()) return;
    for (const row of offeredRavenAsks(db)) {
      if (!ready()) return;
      const ask = readAsk(db, row.askId), raven = readRaven(db, row.ravenId);
      if (!ask || !raven || raven.source !== source() || deliveryHeld(db, ask.questId)) continue;
      const ending = ask.replacedBy ? "" : ask.withdrawnReason ? "This question was withdrawn."
        : ask.answer ? `Answered from ${ask.answer.surface === "slack" ? "Slack" : ask.answer.surface}: ${ask.answer.text}`
        : readQuest(db, ask.questId)?.state === "closed" ? "This quest closed." : undefined;
      if (ending === undefined) continue;
      db.prepare("UPDATE raven_asks SET closed = 1 WHERE ask_id = ?").run(row.askId);
      if (ending) {
        try { await reply.reply(raven.id, raven, ending, { push: "updated", thread: row.thread, bounded: true }); }
        catch (error) { warn(error instanceof Error ? error.message : "Could not send a Raven answer update."); }
      }
    }
    for (const ask of asks.list()) {
      if (!ready()) return;
      if (ask.exact?.kind === "production" || db.prepare("SELECT 1 FROM raven_asks WHERE ask_id = ?").get(ask.id)) continue;
      const stored = readAsk(db, ask.id);
      if (!stored || deliveryHeld(db, stored.questId)) continue;
      const raven = newestRaven(db, stored.questId, source());
      if (!raven?.thread) continue;
      try {
        const current = readSlot(db, stored.questId);
        if (!current) continue;
        const cardUrl = await reply.threadUrl(ask.threadId, `#ask-${ask.id}`);
        if (!ready() || deliveryHeld(db, stored.questId) || raven.source !== source()) continue;
        requireOpenAsk(db, ask.id, ask.version);
        const keeper = { name: current.name, threadUrl: null };
        const plain = !stored.heldActId;
        const handle = reserveRavenAsk(db, raven.id, ask.id, ask.version, raven.thread, plain);
        if (handle === undefined) continue;
        const listing = plain ? [offer(ask, raven.id, handle)] : [];
        const body = plain ? "Tavern needs your answer." : "This card needs you in bb.";
        const fits = ravenReply(raven.id, keeper, body, cardUrl, listing).text.length <= settings().ravenReplyChars;
        const result = await reply.reply(raven.id, raven, fits ? body : "Open the question in bb.", {
          cardUrl, asks: fits ? listing : [], push: ask.version > 1 ? "updated" : "new", keeper,
        });
        if (fits && result.sent) db.prepare("UPDATE raven_asks SET sent_at = ? WHERE ask_id = ?").run(now(), ask.id);
      } catch (error) {
        warn(error instanceof Error ? error.message : "Could not send a Raven question.");
      }
    }
  }

  return { answer, bareChoice, sweep };
}
