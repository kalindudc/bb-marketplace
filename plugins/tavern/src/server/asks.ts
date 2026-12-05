import { randomUUID } from "node:crypto";
import { answerInput, AskRefusal, askDraft, askEffect, askQuestions, DEFAULT_ASK_TEXT_BYTES, DEFAULT_QUESTIONS_PER_ASK, exactBatchReply, plainReceipt, threadAnswer, type AnswerInput, type AskDraft, type AskEffect, type AskQuestion, type AskView } from "../core/ask.ts";
import { parseCharterText, type Charter } from "../core/charter.ts";
import { readPlan } from "../store/plans.ts";
import { readCharter } from "../store/probes.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { applyAskAnswer, insertAsk, lastHeldAsk, latestHeldAsk, readAsk, readOpenAsks, requireOpenAsk, withdrawAsk, type StoredAsk } from "../store/asks.ts";
import type { Database } from "../store/db.ts";
import { openCard, readHeld, readHeldByIds, type HeldAct } from "../store/held-acts.ts";
import { appendHistory } from "../store/history.ts";
import { dueDeliveries, enqueueWake, readDelivery } from "../store/outbox.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readQuest } from "../store/quests.ts";
import { readSlot } from "../store/slots.ts";
import { readSpendHold } from "../store/spend.ts";
import { latestSetupThread } from "../store/setup.ts";
import { answerSetupAsk, insertSetupAsk, openSetupAsks, setupAsk } from "../store/setup-asks.ts";
import { readWorker } from "../store/workers.ts";
import { actCardDetails } from "./guard/card-reply.ts";
import { resolveThreadIdentity } from "./identity.ts";

function bareBatch(db: Database, threadId: ThreadId, text: string) {
  const owner = resolveThreadIdentity(db, threadId);
  if (!owner && latestSetupThread(db)?.threadId !== threadId) return;
  const open = owner ? readOpenAsks(db, owner.questId) : openSetupAsks(db);
  const matches = open.filter(ask => ask.threadId === threadId && ask.questions);
  if (matches.length !== 1) return;
  const ask = matches[0];
  const answers = exactBatchReply(text, ask.questions!);
  if (answers) return { ask, answers };
}

export function isAskReply(db: Database, threadId: ThreadId, text: string) {
  return !!threadAnswer(text) || /^\s*1(?:[abc](?=\s|$)|\s+skip\b)/i.test(text) && !!bareBatch(db, threadId, text);
}

export function createAsks(db: Database, changed: (id: string) => void, now = Date.now, textBytes = () => DEFAULT_ASK_TEXT_BYTES,
  questionsPerAsk = () => DEFAULT_QUESTIONS_PER_ASK, probeApproved = (_path: string) => false) {
  function keeper(threadId: ThreadId) {
    const identity = resolveThreadIdentity(db, threadId);
    if (identity?.job !== "keeper" || identity.state !== "current") {
      throw new AskRefusal("Only the current Keeper can open, revise or withdraw an ask.");
    }
    if (readQuest(db, identity.questId)?.state !== "open") throw new AskRefusal("Reopen the quest before asking.");
    return readSlot(db, identity.questId)!;
  }

  const showsCloseEvidence = (effect?: AskEffect) => effect?.kind === "quest-close" || effect?.kind === "home-quest-close";
  const isCharterProposal = (effect?: AskEffect | null) => effect?.kind === "open-outpost" || effect?.kind === "outpost-charter";

  function open(slot: ReturnType<typeof keeper>, draft: AskDraft, at: number, version: number, effect?: AskEffect) {
    const { defaultAt, ...fields } = askDraft.parse(draft);
    if (defaultAt !== undefined && defaultAt <= at) throw new AskRefusal("Choose a future default time.");
    const limit = textBytes();
    const clip = (text: string) => {
      if (Buffer.byteLength(text) > limit) throw new AskRefusal(`Shorten each ask field to ${limit} bytes; he answers what he reads.`);
      return text;
    };
    return insertAsk(db, {
      question: clip(fields.question), why: showsCloseEvidence(effect) || isCharterProposal(effect) || effect?.kind === "auto-close-criteria" || effect?.kind === "auto-close" ? fields.why : clip(fields.why), meanwhile: clip(fields.meanwhile),
      options: fields.options.map(({ label, detail }) => ({ label: clip(label), detail: clip(detail) })),
      recommendation: fields.recommendation, questId: slot.questId, threadId: slot.threadId, asker: slot.name,
      createdAt: at, version, defaultAt: defaultAt ?? null, heldActId: null, effect,
    });
  }

  function batchFields(raw: unknown) {
    const questions = askQuestions.parse(raw);
    const cap = questionsPerAsk();
    if (questions.length > cap) throw new AskRefusal(`Use at most ${cap} questions on one card.`);
    const limit = textBytes();
    let total = 0;
    for (const { header, question, why, options } of questions) {
      const bytes = [header, question, why ?? "", ...options.flatMap(({ label, detail }) => [label, detail])]
        .reduce((sum, field) => sum + Buffer.byteLength(field), 0);
      if (bytes > limit) throw new AskRefusal(`Shorten each question to ${limit} bytes.`);
      total += bytes;
    }
    if (total > limit) throw new AskRefusal(`Shorten the batch to ${limit} bytes in total.`);
    return { questions, question: `Questions: ${questions.map(({ header }) => header).join(", ")}`,
      why: "", meanwhile: "", options: [], recommendation: null };
  }

  function createBatch(threadId: ThreadId, raw: AskQuestion[]) {
    const identity = resolveThreadIdentity(db, threadId);
    if (!identity || identity.job === "descendant" || identity.state === "fenced")
      throw new AskRefusal("Only the current Keeper or an active worker can open a batch ask.");
    if (readQuest(db, identity.questId)?.state !== "open") throw new AskRefusal("Reopen the quest before asking.");
    const member = identity.job === "keeper" ? readSlot(db, identity.questId) : readWorker(db, threadId);
    if (!member) throw new AskRefusal("This thread is not a current member of the quest.");
    const ask = insertAsk(db, { ...batchFields(raw), questId: identity.questId, threadId, asker: member.name,
      createdAt: now(), version: 1, defaultAt: null, heldActId: null });
    changed(ask.id);
    return view(ask);
  }

  function createSetup(threadId: ThreadId, raw: AskDraft | { questions: AskQuestion[] }) {
    if (latestSetupThread(db)?.threadId !== threadId) throw new AskRefusal("Only the current setup interview can ask these questions.");
    const fields = "questions" in raw ? batchFields(raw.questions) : askDraft.parse(raw);
    if ("defaultAt" in fields && fields.defaultAt !== undefined) throw new AskRefusal("Setup questions do not have timed defaults.");
    if (!("questions" in fields) && [fields.question, fields.why, fields.meanwhile, ...fields.options.flatMap(row => [row.label, row.detail])]
      .some(field => Buffer.byteLength(field) > textBytes())) throw new AskRefusal("Shorten the setup question and options.");
    const ask = insertSetupAsk(db, threadId, now(), fields);
    changed(ask.id);
    return ask;
  }

  function owned(questId: QuestId, id: string, version: number) {
    const ask = readAsk(db, id);
    if (!ask || ask.questId !== questId || ask.heldActId) throw new AskRefusal("Choose an open decision on this quest.");
    return requireOpenAsk(db, id, version);
  }

  const askIdentity = db.prepare<[ThreadId, QuestId], NonNullable<AskView["identity"]>>(`
    SELECT q.kind, COALESCE(w.job, CASE WHEN q.kind = 'home' THEN 'home-keeper' ELSE 'keeper' END) AS job
    FROM quests q LEFT JOIN workers w ON w.thread_id = ? AND w.quest_id = q.quest_id WHERE q.quest_id = ?
  `);

  function view({ heldActId, effect, ...ask }: StoredAsk, held?: HeldAct): AskView {
    const exact = held ? { ...actCardDetails(held), ...(held.cardThread !== ask.threadId && { canReply: false }) } : null;
    const identity = askIdentity.get(ask.threadId, ask.questId);
    const result: AskView = { ...ask, exact, ...(identity && { identity }), ...(effect && { hasEffect: true }), status: ask.withdrawnReason ? "withdrawn"
      : held?.state === "expired" ? "expired" : ask.answer ? "answered" : "open" };
    if (isCharterProposal(effect)) {
      const preview = ({ probes, ...charter }: Charter) => ({ ...charter, probes: probes.map(path => ({ path, approved: probeApproved(path) })) });
      const next = parseCharterText(effect.charter);
      result.outpost = { next: preview(next) };
      result.why = next.instructions;
      if (effect.kind === "outpost-charter") {
        const previous = effect.before ? parseCharterText(effect.before)
          : readPlan(db, ask.questId).changeCount === effect.basedOn ? readCharter(db, ask.questId) : null;
        result.outpost.previous = previous && preview(previous);
      }
    }
    return result;
  }

  function get(id: string, threadId?: ThreadId) {
    const ask = readAsk(db, id);
    if (ask) return threadId && ask.threadId !== threadId ? null : view(ask, ask.heldActId ? readHeld(db, ask.heldActId) : undefined);
    const setup = setupAsk(db, id);
    return setup && (!threadId || setup.threadId === threadId) ? setup : null;
  }

  function create(threadId: ThreadId, draft: AskDraft, effect?: AskEffect) {
    const slot = keeper(threadId);
    const ask = db.transaction(() => {
      if (effect && (showsCloseEvidence(effect) || effect.kind === "auto-close" || effect.kind === "auto-close-criteria" || effect.kind === "outpost-charter")) {
        const targets = effect.kind === "home-quest-close" ? new Set(effect.targets.map(({ questId }) => questId)) : null;
        const previous = readOpenAsks(db, slot.questId).find(({ effect: pending }) => pending?.kind === effect.kind &&
          (pending.kind !== "home-quest-close" || targets?.size === pending.targets.length &&
            pending.targets.every(({ questId }) => targets.has(questId))));
        if (previous) {
          if (JSON.stringify(previous.effect) === JSON.stringify(askEffect.parse(effect)) && previous.why === draft.why && previous.recommendation === draft.recommendation) return previous;
          const next = open(slot, draft, now(), previous.version + 1, effect);
          withdrawAsk(db, previous, "Superseded by the revised proposal.", now(), next.id);
          changed(previous.id);
          return next;
        }
      }
      return open(slot, draft, now(), 1, effect);
    }).immediate();
    changed(ask.id);
    return view(ask);
  }

  function revise(threadId: ThreadId, id: string, version: number, reason: string, draft: AskDraft | { questions: AskQuestion[] }) {
    const slot = keeper(threadId);
    const at = now();
    const next = db.transaction(() => {
      const old = owned(slot.questId, id, version);
      if (old.effect) throw new AskRefusal("Withdraw this proposal and open a new one to change its terms.");
      const next = "questions" in draft ? insertAsk(db, { ...batchFields(draft.questions), questId: slot.questId,
        threadId, asker: slot.name, createdAt: at, version: version + 1, defaultAt: null, heldActId: null })
        : open(slot, draft, at, version + 1);
      withdrawAsk(db, old, reason, at, next.id);
      return next;
    }).immediate();
    changed(id);
    changed(next.id);
    return view(next);
  }

  function withdraw(threadId: ThreadId, id: string, version: number, reason: string) {
    const slot = keeper(threadId);
    const ask = owned(slot.questId, id, version);
    if (readSpendHold(db, slot.questId)?.askId === ask.id) throw new AskRefusal("Only the user can resolve a spend-cap ask.");
    withdrawAsk(db, ask, reason, now());
    changed(id);
    return get(id)!;
  }

  function answer(id: string, version: number, raw: AnswerInput, surface: "card" | "slack" = "card") {
    const input = answerInput.parse(raw);
    db.transaction(() => {
      const at = now();
      const setup = setupAsk(db, id);
      if (setup) {
        if (surface !== "card") throw new AskRefusal("Answer setup questions in bb.");
        answerSetupAsk(db, setup, version, plainReceipt(setup, input, surface, at, textBytes()), true);
        return;
      }
      const ask = requireOpenAsk(db, id, version);
      if (!ask.heldActId) {
        if (readQuest(db, ask.questId)?.state !== "open") throw new AskRefusal("The quest closed.");
        applyAskAnswer(db, ask, plainReceipt(ask, input, surface, at, textBytes()), true);
        return;
      }
      if (surface === "slack") throw new AskRefusal("This exact act needs you in bb.");
      const held = readHeld(db, ask.heldActId);
      if (!held || !["waiting", "escalated"].includes(held.state) || held.approver !== "user" ||
          (held.cardThread && held.cardThread !== ask.threadId) || latestHeldAsk(db, held.id)?.id !== ask.id ||
          readSlot(db, ask.questId)?.threadId !== ask.threadId) {
        throw new AskRefusal("This exact-act card is no longer open in this thread.");
      }
      if (input.action !== "words") throw new AskRefusal("Use the exact-act card's named button or decline.");
      const noteId = `ask-message:${randomUUID()}`;
      enqueueWake(db, { id: noteId, questId: ask.questId, kind: "ask-message",
        event: `Message about ask ${ask.id} (approves nothing): ${input.text}` }, at);
      appendHistory(db, { questId: ask.questId, at, kind: "ask-message", detail: { id, version, noteId, text: input.text } });
    }).immediate();
    changed(id);
    return get(id)!;
  }

  function reply(threadId: ThreadId, text: string, at: number) {
    const parsed = threadAnswer(text);
    const bare = !parsed && bareBatch(db, threadId, text);
    const target = parsed ? get(parsed.id) : bare ? get(bare.ask.id) : null;
    if (target?.questions || target?.setup) {
      if (target.threadId !== threadId || at < target.createdAt || target.status !== "open" ||
          !target.setup && readQuest(db, target.questId as QuestId)?.state !== "open") return;
      const answers = (bare && bare.answers) || (parsed?.input.action === "words" && target.questions && exactBatchReply(parsed.input.text, target.questions));
      const input: AnswerInput | undefined = answers ? { action: "batch", answers } : target.questions ? undefined : parsed?.input;
      if (!input || parsed && parsed.version !== target.version) return;
      db.transaction(() => {
        const receipt = plainReceipt(target, input, "thread", now(), textBytes());
        if (target.setup) answerSetupAsk(db, setupAsk(db, target.id)!, target.version, receipt, false);
        else applyAskAnswer(db, requireOpenAsk(db, target.id, target.version), receipt, false);
      }).immediate();
      changed(target.id);
      return;
    }
    if (!parsed || latestSetupThread(db)?.threadId === threadId) return;
    const identity = resolveThreadIdentity(db, threadId);
    if (identity?.job !== "keeper" || identity.state !== "current") {
      throw new AskRefusal("Answer this ask in its Keeper's thread.");
    }
    const { questId } = keeper(threadId);
    const { id, version, input } = parsed;
    db.transaction(() => {
      const ask = owned(questId, id, version);
      if (at < ask.createdAt) throw new AskRefusal("This message is older than the ask.");
      if (input.action === "words" && !input.text) throw new AskRefusal("Write an answer after the colon.");
      applyAskAnswer(db, ask, plainReceipt(ask, input, "thread", now()), false);
    }).immediate();
    changed(id);
  }

  function sweepDefaults() {
    const at = now();
    for (const id of dueDeliveries(db, at, "ask-default")) {
      const applied = db.transaction(() => {
        const row = readDelivery(db, id);
        if (!row || row.state !== "pending" || deliveryHeld(db, row.questId)) return;
        if (readQuest(db, row.questId)?.state !== "open") return;
        const ask = readAsk(db, row.event);
        if (!ask || ask.heldActId || ask.answer || ask.withdrawnReason || ask.recommendation === null) {
          throw new Error("A pending timed default must refer to an open plain ask.");
        }
        const input = { action: "option" as const, option: ask.recommendation };
        applyAskAnswer(db, ask, plainReceipt(ask, input, "timer", at), true);
        return ask.id;
      }).immediate();
      if (applied) changed(applied);
    }
  }

  return {
    create, createBatch, createSetup, revise, withdraw, get, answer, reply, sweepDefaults, refresh: changed,
    canSetupAsk: (threadId: ThreadId) => latestSetupThread(db)?.threadId === threadId,
    forThread: (threadId: ThreadId) => {
      const owner = resolveThreadIdentity(db, threadId);
      return (owner ? readOpenAsks(db, owner.questId).filter(ask => ask.questions && ask.threadId === threadId).map(ask => view(ask))
        : openSetupAsks(db).filter(ask => ask.threadId === threadId));
    },
    heldCard: (threadId: ThreadId) => {
      const held = openCard(db, threadId);
      const ask = held ? latestHeldAsk(db, held.id) : lastHeldAsk(db, threadId);
      return ask?.heldActId ? view(ask, held ?? readHeld(db, ask.heldActId)) : null;
    },
    list: (questId?: QuestId) => {
      const rows = readOpenAsks(db, questId);
      const acts = readHeldByIds(db, rows.flatMap(({ heldActId }) => heldActId ? [heldActId] : []));
      const plain = rows.map((row) => view(row, row.heldActId ? acts.get(row.heldActId) : undefined)).filter(({ status }) => status === "open");
      return questId ? plain : [...plain, ...openSetupAsks(db)];
    },
  };
}

export type Asks = ReturnType<typeof createAsks>;
