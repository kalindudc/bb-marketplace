import { randomUUID } from "node:crypto";
import { answerInput, AskRefusal, askDraft, askEffect, DEFAULT_ASK_TEXT_BYTES, plainReceipt, threadAnswer, type AnswerInput, type AskDraft, type AskEffect, type AskView } from "../core/ask.ts";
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
import { actCardDetails } from "./guard/card-reply.ts";
import { resolveThreadIdentity } from "./identity.ts";

export function createAsks(db: Database, changed: (id: string) => void, now = Date.now, textBytes = () => DEFAULT_ASK_TEXT_BYTES) {
  function keeper(threadId: ThreadId) {
    const identity = resolveThreadIdentity(db, threadId);
    if (identity?.job !== "keeper" || identity.state !== "current") {
      throw new AskRefusal("Only the current Keeper can open, revise or withdraw an ask.");
    }
    if (readQuest(db, identity.questId)?.state !== "open") throw new AskRefusal("Reopen the quest before asking.");
    return readSlot(db, identity.questId)!;
  }

  const showsCloseEvidence = (effect?: AskEffect) => effect?.kind === "quest-close" || effect?.kind === "home-quest-close";

  function open(slot: ReturnType<typeof keeper>, draft: AskDraft, at: number, version: number, effect?: AskEffect) {
    const { defaultAt, ...fields } = askDraft.parse(draft);
    if (defaultAt !== undefined && defaultAt <= at) throw new AskRefusal("Choose a future default time.");
    const limit = textBytes();
    const clip = (text: string) => {
      if (Buffer.byteLength(text) > limit) throw new AskRefusal(`Shorten each ask field to ${limit} bytes; he answers what he reads.`);
      return text;
    };
    return insertAsk(db, {
      question: clip(fields.question), why: showsCloseEvidence(effect) || effect?.kind === "auto-close-criteria" || effect?.kind === "auto-close" ? fields.why : clip(fields.why), meanwhile: clip(fields.meanwhile),
      options: fields.options.map(({ label, detail }) => ({ label: clip(label), detail: clip(detail) })),
      recommendation: fields.recommendation, questId: slot.questId, threadId: slot.threadId, asker: slot.name,
      createdAt: at, version, defaultAt: defaultAt ?? null, heldActId: null, effect,
    });
  }

  function owned(questId: QuestId, id: string, version: number) {
    const ask = readAsk(db, id);
    if (!ask || ask.questId !== questId || ask.heldActId) throw new AskRefusal("Choose an open decision on this quest.");
    return requireOpenAsk(db, id, version);
  }

  function view({ heldActId, effect, ...ask }: StoredAsk, held?: HeldAct): AskView {
    const exact = held ? { ...actCardDetails(held), ...(held.cardThread !== ask.threadId && { canReply: false }) } : null;
    return { ...ask, exact, ...(effect && { hasEffect: true }), status: ask.withdrawnReason ? "withdrawn"
      : held?.state === "expired" ? "expired" : ask.answer ? "answered" : "open" };
  }

  function get(id: string, threadId?: ThreadId) {
    const ask = readAsk(db, id);
    if (!ask || (threadId && ask.threadId !== threadId)) return null;
    return view(ask, ask.heldActId ? readHeld(db, ask.heldActId) : undefined);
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

  function revise(threadId: ThreadId, id: string, version: number, reason: string, draft: AskDraft) {
    const slot = keeper(threadId);
    const at = now();
    const next = db.transaction(() => {
      const old = owned(slot.questId, id, version);
      if (old.effect) throw new AskRefusal("Withdraw this proposal and open a new one to change its terms.");
      const next = open(slot, draft, at, version + 1);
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
      const ask = requireOpenAsk(db, id, version);
      const at = now();
      if (!ask.heldActId) {
        if (readQuest(db, ask.questId)?.state !== "open") throw new AskRefusal("The quest closed.");
        applyAskAnswer(db, ask, plainReceipt(ask, input, surface, at), true);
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
    if (!parsed) return;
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
    create, revise, withdraw, get, answer, reply, sweepDefaults, refresh: changed,
    heldCard: (threadId: ThreadId) => {
      const held = openCard(db, threadId);
      const ask = held ? latestHeldAsk(db, held.id) : lastHeldAsk(db, threadId);
      return ask?.heldActId ? view(ask, held ?? readHeld(db, ask.heldActId)) : null;
    },
    list: (questId?: QuestId) => {
      const rows = readOpenAsks(db, questId);
      const acts = readHeldByIds(db, rows.flatMap(({ heldActId }) => heldActId ? [heldActId] : []));
      return rows.map((row) => view(row, row.heldActId ? acts.get(row.heldActId) : undefined)).filter(({ status }) => status === "open");
    },
  };
}

export type Asks = ReturnType<typeof createAsks>;
