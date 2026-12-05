import { randomUUID } from "node:crypto";
import { z } from "zod";
import { askEffect, askQuestions, AskRefusal, OWN_WORDS, questionAnswer, type AskEffect, type AskView, type Receipt } from "../core/ask.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import type { Database } from "./db.ts";
import { appendHistory } from "./history.ts";
import { clearSpendHold, readSpendHold, writeSpendCap } from "./spend.ts";
import { enqueueWake } from "./outbox.ts";

export type StoredAsk = Omit<AskView, "questId" | "status" | "exact" | "hasEffect"> & { questId: QuestId; heldActId: string | null; effect: AskEffect | null };
type Insert = Pick<StoredAsk, "questId" | "threadId" | "asker" | "createdAt" | "question" | "why" | "options" |
  "recommendation" | "meanwhile" | "defaultAt" | "heldActId" | "version" | "questions"> & { effect?: AskEffect };

const fields = `id, quest_id AS questId, asker_thread_id AS threadId, asker, created_at AS createdAt,
  question, why, options, CAST(recommendation AS INTEGER) AS recommendation, meanwhile, default_at AS defaultAt,
  held_act_id AS heldActId, version, withdrawn_reason AS withdrawnReason, replaced_by AS replacedBy, answer, effect, effect_failure AS effectFailure, questions, slack_answers AS slackAnswers`;
type Row = Omit<StoredAsk, "options" | "answer" | "custom" | "effect" | "questions" | "slackAnswers"> & {
  options: string; answer: string | null; effect: string | null; questions: string | null; slackAnswers: string | null;
};
const slackAnswersSchema = z.array(questionAnswer);
const decode = ({ questions, slackAnswers, ...row }: Row): StoredAsk => ({
  ...row, options: JSON.parse(row.options), answer: row.answer === null ? null : JSON.parse(row.answer), custom: OWN_WORDS,
  effect: row.effect === null ? null : askEffect.parse(JSON.parse(row.effect)),
  ...(questions !== null && { questions: askQuestions.parse(JSON.parse(questions)) }),
  ...(slackAnswers !== null && { slackAnswers: slackAnswersSchema.parse(JSON.parse(slackAnswers)) }),
});
const open = "answer IS NULL AND withdrawn_reason IS NULL";
const deadlineId = (id: string) => `ask-default:${id}`;

export function failAskEffect(db: Database, ask: StoredAsk, reason: string, at: number) {
  return db.transaction(() => {
    if (!db.prepare("UPDATE outbox SET state = 'cancelled' WHERE kind = 'ask-effect' AND payload = ? AND state = 'pending'").run(ask.id).changes) return false;
    db.prepare("UPDATE asks SET effect_failure = ? WHERE id = ?").run(reason, ask.id);
    appendHistory(db, { questId: ask.questId, at, kind: "ask-effect-failed",
      detail: { askId: ask.id, effect: ask.effect?.kind, reason } });
    return true;
  }).immediate();
}

export function readAsk(db: Database, id: string): StoredAsk | undefined {
  const row = db.prepare<[string], Row>(`SELECT ${fields} FROM asks WHERE id = ?`).get(id);
  return row && decode(row);
}

export function latestHeldAsk(db: Database, heldActId: string): StoredAsk | undefined {
  const row = db.prepare<[string], Row>(
    `SELECT ${fields} FROM asks WHERE held_act_id = ? ORDER BY version DESC LIMIT 1`,
  ).get(heldActId);
  return row && decode(row);
}

export function lastHeldAsk(db: Database, threadId: ThreadId): StoredAsk | undefined {
  const row = db.prepare<[ThreadId], Row>(`SELECT ${fields} FROM asks WHERE held_act_id IS NOT NULL AND asker_thread_id = ?
    AND (answer IS NOT NULL OR withdrawn_reason IS NOT NULL OR EXISTS (
      SELECT 1 FROM held_acts h WHERE h.id = asks.held_act_id AND (h.card_opened_at IS NOT NULL OR h.state = 'expired')
    )) ORDER BY rowid DESC LIMIT 1`).get(threadId);
  return row && decode(row);
}

export function readOpenAsks(db: Database, questId?: QuestId): StoredAsk[] {
  return db.prepare<[QuestId | null, QuestId | null], Row>(
    `SELECT ${fields} FROM asks WHERE ${open} AND (? IS NULL OR quest_id = ?)
      AND (held_act_id IS NULL OR EXISTS (SELECT 1 FROM held_acts h WHERE h.id = asks.held_act_id AND h.state IN ('waiting', 'escalated')))
      AND EXISTS (SELECT 1 FROM quests q WHERE q.quest_id = asks.quest_id AND q.state = 'open' AND q.retired_at IS NULL)
      ORDER BY created_at, rowid`,
  ).all(questId ?? null, questId ?? null).map(decode);
}

export function insertAsk(db: Database, input: Insert): StoredAsk {
  if (input.questions && (input.heldActId || input.effect || input.defaultAt !== null)) {
    throw new AskRefusal("A batch cannot run an act, apply a change or use a timed default.");
  }
  if (input.heldActId && input.defaultAt !== null) throw new AskRefusal("An exact act cannot have a timed default.");
  if (input.effect && (input.defaultAt !== null || input.heldActId)) {
    throw new AskRefusal("An ask with an effect must be a plain ask without a timed default.");
  }
  const id = randomUUID();
  db.transaction(() => {
    db.prepare(`INSERT INTO asks (id, quest_id, asker_thread_id, asker, created_at, question, why, options,
      recommendation, meanwhile, default_at, held_act_id, version, effect, questions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.questId, input.threadId, input.asker, input.createdAt, input.question, input.why, JSON.stringify(input.options),
        input.recommendation, input.meanwhile, input.defaultAt, input.heldActId, input.version, input.effect ? JSON.stringify(askEffect.parse(input.effect)) : null,
        input.questions ? JSON.stringify(askQuestions.parse(input.questions)) : null);
    appendHistory(db, { questId: input.questId, at: input.createdAt, kind: "ask-opened", detail: { id, version: input.version } });
    if (input.defaultAt !== null) enqueueWake(db, {
      id: deadlineId(id), questId: input.questId, kind: "ask-default", event: id, notBefore: input.defaultAt,
    }, input.createdAt);
  }).immediate();
  return readAsk(db, id)!;
}

export function requireOpenAsk(db: Database, id: string, version: number): StoredAsk {
  const ask = readAsk(db, id);
  if (!ask) throw new AskRefusal("This ask was not found.");
  if (ask.version !== version) throw new AskRefusal(`Stale ask version. The card is v${ask.version}.`);
  if (ask.withdrawnReason) throw new AskRefusal(`This ask was withdrawn: ${ask.withdrawnReason}${ask.replacedBy ? ` (replaced by ${ask.replacedBy})` : ""}`);
  if (ask.answer) throw new AskRefusal(`Already answered: ${ask.answer.text} (${ask.answer.surface}, ${new Date(ask.answer.at).toISOString()}).`);
  return ask;
}

function voidDefault(db: Database, id: string) {
  db.prepare("DELETE FROM outbox WHERE id = ? AND state = 'pending'").run(deadlineId(id));
}

export function withdrawAsk(db: Database, ask: StoredAsk, reason: string, at: number, replacedBy: string | null = null): void {
  db.transaction(() => {
    const updated = db.prepare(`UPDATE asks SET withdrawn_reason = ?, replaced_by = ? WHERE id = ? AND version = ? AND ${open}`)
      .run(reason, replacedBy, ask.id, ask.version);
    if (updated.changes !== 1) throw new AskRefusal("This ask is no longer open.");
    voidDefault(db, ask.id);
    appendHistory(db, { questId: ask.questId, at, kind: "ask-withdrawn", detail: { id: ask.id, version: ask.version, reason, replacedBy } });
  }).immediate();
}

export function applyAskAnswer(db: Database, ask: StoredAsk, answer: Receipt, wake: boolean): void {
  db.transaction(() => {
    const updated = db.prepare(`UPDATE asks SET answer = ? WHERE id = ? AND version = ? AND ${open}`)
      .run(JSON.stringify(answer), ask.id, ask.version);
    if (updated.changes !== 1) throw new AskRefusal("This ask is no longer open.");
    voidDefault(db, ask.id);
    appendHistory(db, { questId: ask.questId, at: answer.at, kind: "ask-answered",
      detail: { askId: ask.id, version: ask.version, answer } });
    if (ask.effect && answer.by === "user" && answer.option === 1) {
      if (ask.effect.kind === "raise-cap") {
        const hold = readSpendHold(db, ask.questId);
        if (hold?.askId !== ask.id || ask.effect.usd <= hold.cap) throw new AskRefusal("The spend cap changed. Check the quest's current cap.");
        writeSpendCap(db, ask.questId, ask.effect.usd, answer.at);
        clearSpendHold(db, ask.questId, answer.at);
        appendHistory(db, { questId: ask.questId, at: answer.at, kind: "ask-effect-applied",
          detail: { askId: ask.id, effect: ask.effect.kind, target: ask.questId } });
      } else {
        enqueueWake(db, { id: `ask-effect:${ask.id}`, questId: ask.questId, kind: "ask-effect", event: ask.id }, answer.at);
      }
    }
    if (wake && !enqueueWake(db, {
      ...(answer.batch && { threadId: ask.threadId }),
      id: `ask-answer:${ask.id}`, questId: ask.questId, kind: "answer",
      event: answer.batch ? `Answers to your questions:\n\n${answer.text}`
        : `Answer to “${ask.question}”: ${answer.text}\nAsk ${ask.id} v${ask.version}.${answer.note ? `\nNote: ${answer.note}` : ""}`,
    }, answer.at)) throw new Error("Answer already has a delivery");
  }).immediate();
}
