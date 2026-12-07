import { AskRefusal, exactAskOption, type AnswerInput, type AskQuestion, type AskView, type QuestionAnswer } from "../../core/ask.ts";
import type { Settings } from "../../core/settings.ts";
import { ravenBareChoice, ravenChoice, ravenNegation, ravenReply, safeRavenText, type RavenOffer } from "../../core/raven.ts";
import type { Database } from "../../store/db.ts";
import { readAsk, readOpenAsks, requireOpenAsk } from "../../store/asks.ts";
import { offeredRavenAsks, ravenAsk, reserveRavenAsk, threadRavenAsks, type RavenAsk } from "../../store/raven-asks.ts";
import { newestRaven, readRaven, type Raven } from "../../store/ravens.ts";
import { deliveryHeld, readGlobalPause } from "../../store/pause.ts";
import { readQuest } from "../../store/quests.ts";
import { readSlot } from "../../store/slots.ts";
import type { Asks } from "../asks.ts";
import type { RavenReplies } from "./reply.ts";

function cardAnswer(handle: number, text: string, state: string) {
  const choice = text.replace(/\s+/g, " ").trim();
  return `Card ${handle}${state}: ${choice}${/[.?!]$/.test(choice) ? "" : "."}`;
}

function batchChoice(text: string, question: AskQuestion): QuestionAnswer | undefined {
  const option = exactAskOption(text, question.options);
  if (option) return { action: "option", option };
  if (/^skip$/i.test(text.trim())) return { action: "skip" };
  const words = /^my answer:\s*(\S[\s\S]*)$/i.exec(text.trim())?.[1];
  if (words) return { action: "words", text: words };
}

function offer(ask: AskView | AskQuestion & { defaultAt: null }, id: string, handle: number): RavenOffer {
  return {
    handle, kind: "plain", kindLabel: "Question", question: safeRavenText(ask.question), why: safeRavenText(ask.why ?? ""), deadline: ask.defaultAt,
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
    if (raven.source !== source() || !row || (thread && row.thread !== thread))
      throw new AskRefusal(`I can't find card ${handle} in this chat. Check the card number and try again.`);
    const stored = readAsk(db, row.askId);
    if (!stored || stored.questId !== raven.questId) throw new AskRefusal(`Card ${handle} is no longer available. Check the latest card.`);
    if (stored.heldActId) throw new AskRefusal("This card needs you in bb.");
    if (stored.answer?.batch && (row.sentAt !== null || stored.slackAnswers?.length)) throw new AskRefusal(`Card ${handle} is already answered.`);
    if (row.sentAt === null || at <= row.sentAt) {
      const value = /^\d+$/.test(text.trim()) ? `Your "${text.trim()}"` : "Your reply";
      throw new AskRefusal(`${value} came before card ${handle} was sent, so I didn't use it. Reply again to answer card ${handle}.`);
    }
    if (stored.answer) throw new AskRefusal(cardAnswer(handle, stored.answer.text, " is already answered"));
    if (stored.replacedBy || stored.version !== row.version)
      throw new AskRefusal(`Card ${handle} was replaced. Answer the latest card instead.`);
    if (stored.withdrawnReason) throw new AskRefusal(`Card ${handle} was withdrawn: ${stored.withdrawnReason}`);
    const ask = requireOpenAsk(db, row.askId, row.version);
    if (row.closed) throw new AskRefusal(`Card ${handle} is closed. Check the latest card.`);
    if (readQuest(db, ask.questId)?.state !== "open") throw new AskRefusal("This quest is closed, so the card can't take another answer.");
    if (settings().ravenPushAsks === "off") throw new AskRefusal("Raven questions are turned off. Answer in bb.");
    if (!text.trim()) throw new AskRefusal("Write an option or answer in your own words after the number.");
    if (Buffer.byteLength(text) > settings().askTextBytes) throw new AskRefusal("Shorten the answer or use bb.");
    if (ask.questions) {
      const previous = ask.slackAnswers ?? [];
      const question = ask.questions[previous.length];
      const picked = question && batchChoice(text, question);
      if (!picked) throw new AskRefusal("Reply with a listed option, “skip”, or “my answer:” followed by your answer.");
      const answers = [...previous, picked];
      const bytes = answers.reduce((sum, answer) => sum + (answer.action === "words" ? Buffer.byteLength(answer.text) : 0), 0);
      if (bytes > settings().askTextBytes) throw new AskRefusal("Shorten your written answers or use bb.");
      if (answers.length === ask.questions.length) {
        asks.answer(ask.id, ask.version, { action: "batch", answers }, "slack");
        return ask.id;
      }
      db.transaction(() => {
        requireOpenAsk(db, ask.id, ask.version);
        db.prepare("UPDATE asks SET slack_answers = ? WHERE id = ?").run(JSON.stringify(answers), ask.id);
        db.prepare("UPDATE raven_asks SET sent_at = NULL WHERE ask_id = ?").run(ask.id);
      }).immediate();
      asks.refresh(ask.id);
      return ask.id;
    }
    if (ravenNegation(text)) throw new AskRefusal("Which option did you mean? Reply with the number.");
    const selected = choice ?? ravenChoice(text, ask.options);
    if (selected.action === "words" && /^\d+$/.test(text.trim()))
      throw new AskRefusal(`Card ${handle} has no option ${text.trim()}. Reply with one of the numbers on the card.`);
    asks.answer(ask.id, ask.version, selected, "slack");
    return ask.id;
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
    const number = /^\d+$/.test(text.trim());
    const matchesBatch = (ask: ReturnType<typeof readAsk>) => {
      const question = ask?.questions?.[ask.slackAnswers?.length ?? 0];
      return question && batchChoice(text, question);
    };
    if (candidates.length > 1) {
      if (settings().ravenPushAsks === "off" || !number && !candidates.some(({ ask }) => ask.questions
        ? matchesBatch(ask) : ravenBareChoice(text, ask.options, !!ask.effect))) return;
      return { kind: "clarification" as const, text: "More than one card is open. Copy the reply line from the card you mean and replace the final number with your choice." };
    }
    const sent = candidates.length ? [] : offers.filter(row => row.sentAt !== null || row.batchSent > 0);
    const latest = sent.reduce<RavenAsk | undefined>((last, row) => !last || row.handle > last.handle ? row : last, undefined);
    const row = candidates[0]?.row ?? (sent.length === 1 || number ? latest : undefined);
    if (!row) return;
    const ask = candidates[0]?.ask ?? readAsk(db, row.askId);
    if (!ask) return;
    if (number || ask.questions && matchesBatch(ask)) return { kind: "selection" as const, handle: row.handle };
    if (ask.questions) return;
    if (row.sentAt === null) return;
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
      await settle(row);
      if (ready() && row.batchSent > 0 && row.sentAt === null) await nextQuestion(row, ready);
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
        if (ask.questions) {
          await sendQuestion(ask, raven, handle, 0, cardUrl, keeper, ask.version > 1 ? "updated" : "new");
          continue;
        }
        const listing = plain ? [offer(ask, raven.id, handle)] : [];
        const body = plain ? `Card ${handle} needs your answer.` : "Open the card in bb to decide.";
        const fits = ravenReply(raven.id, keeper, body, cardUrl, listing).text.length <= settings().ravenReplyChars;
        const result = await reply.reply(raven.id, raven, { outcome: fits ? body : "Open the question in bb." }, {
          cardUrl, asks: fits ? listing : [], push: ask.version > 1 ? "updated" : "new", keeper,
        });
        if (fits && result.sent) db.prepare("UPDATE raven_asks SET sent_at = ? WHERE ask_id = ?").run(now(), ask.id);
      } catch (error) {
        warn(error instanceof Error ? error.message : "Could not send a Raven question.");
      }
    }
  }

  async function sendQuestion(ask: AskView, raven: Raven, handle: number, index: number, cardUrl: string,
    keeper: { name: string; threadUrl: null }, push: "new" | "updated") {
    const question = ask.questions![index];
    const body = `Card ${handle}, question ${index + 1} of ${ask.questions!.length}: ${safeRavenText(question.header).replace(/\n/g, " ")}`;
    const listing = offer({ ...question, defaultAt: null }, raven.id, handle);
    listing.options.push({ id: "skip", label: "Skip", detail: "Leave this question unanswered.", recommended: false });
    listing.reply += " (or reply skip, or my answer: followed by your answer)";
    const fits = ravenReply(raven.id, keeper, body, cardUrl, [listing]).text.length <= settings().ravenReplyChars;
    // Claim the step before posting: a reply program can post and then fail.
    if (!db.prepare("UPDATE raven_asks SET batch_sent = ? WHERE ask_id = ? AND batch_sent = ? AND closed = 0")
      .run(index + 1, ask.id, index).changes) return;
    const result = await reply.reply(raven.id, raven, { outcome: fits ? body : "Open the question in bb." }, {
      cardUrl, asks: fits ? [listing] : [], push, keeper,
      owed: index > 0 ? { deliveryId: `ask-answer:${ask.id}` } : undefined,
    });
    if (fits && result.sent) db.prepare("UPDATE raven_asks SET sent_at = ? WHERE ask_id = ?").run(now(), ask.id);
  }

  async function nextQuestion(row: RavenAsk, ready: () => unknown) {
    const ask = asks.get(row.askId), raven = readRaven(db, row.ravenId);
    if (!ask?.questions || ask.status !== "open" || !raven?.questId || raven.source !== source() || row.batchSent >= ask.questions.length ||
        ask.slackAnswers?.length !== row.batchSent || deliveryHeld(db, raven.questId) ||
        readQuest(db, raven.questId)?.state !== "open") return;
    try {
      const cardUrl = await reply.threadUrl(ask.threadId, `#ask-${ask.id}`);
      if (!ready() || raven.source !== source() || deliveryHeld(db, raven.questId)) return;
      const open = requireOpenAsk(db, ask.id, ask.version);
      if (readQuest(db, open.questId)?.state !== "open") return;
      await sendQuestion(ask, raven, row.handle, row.batchSent, cardUrl, { name: ask.asker, threadUrl: null }, "new");
    } catch (error) {
      if (asks.get(row.askId)?.status === "open") warn(error instanceof Error ? error.message : "Could not send the next Raven question.");
    }
  }

  async function settle(row: RavenAsk) {
    const ask = readAsk(db, row.askId), raven = readRaven(db, row.ravenId);
    if (!ask || !raven || raven.source !== source() || deliveryHeld(db, ask.questId) || !settings().ravenReply) return;
    const ending = ask.replacedBy ? "" : ask.withdrawnReason ? `Card ${row.handle} was withdrawn.`
      : ask.answer?.batch ? (row.sentAt === null && !ask.slackAnswers?.length ? "" : ask.answer.surface === "slack"
        ? `Card ${row.handle} answered. All ${ask.answer.batch.length} answers were saved for ${ask.asker}.`
        : `Card ${row.handle} was answered in Tavern.`)
      : ask.answer ? cardAnswer(row.handle, ask.answer.text, " answered")
      : readQuest(db, ask.questId)?.state === "closed" ? `Card ${row.handle} closed with the quest.` : undefined;
    if (ending === undefined || !db.prepare("UPDATE raven_asks SET closed = 1 WHERE ask_id = ? AND closed = 0").run(row.askId).changes) return;
    if (ending) {
      try { await reply.reply(raven.id, raven, { outcome: ending }, {
        push: "updated", thread: row.thread, bounded: true, owed: { deliveryId: `ask-answer:${ask.id}` },
      }); }
      catch (error) { warn(error instanceof Error ? error.message : "Could not send a Raven answer update."); }
    }
  }
  return { answer, bareChoice, sweep, settle };
}
