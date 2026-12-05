import { AskRefusal, keeperReview, RUN_ONCE, type KeeperReview } from "../../core/ask.ts";
import { boundConsent } from "../../core/binding.ts";
import { approverFor, isHeld, replayInvocation, type HeldState } from "../../core/held-acts.ts";
import type { GuardPolicy } from "../../core/matcher.ts";
import type { QuestId, ThreadId } from "../../core/ids.ts";
import { drainProductionHolds, grantDirectory, readGuardRecords, type GuardRecord } from "../../guard/grants-file.ts";
import type { PluginIdentity } from "../../plugin-id.ts";
import { applyAskAnswer, insertAsk, latestHeldAsk, requireOpenAsk, withdrawAsk } from "../../store/asks.ts";
import type { Database } from "../../store/db.ts";
import { recordedRollback } from "../../store/deploys.ts";
import { GRANT_MS, publishGrant, reconcileGrant, useGrantDirectory } from "../../store/grants.ts";
import { approvedForCall, getOrInsertHeld, holdsForSweep, openCard, readHeld, rememberConsent, type HeldAct } from "../../store/held-acts.ts";
import { appendHistory } from "../../store/history.ts";
import { enqueueWake } from "../../store/outbox.ts";
import { readHome } from "../../store/quests.ts";
import { readSlot } from "../../store/slots.ts";
import { newestTypedMessage, readTypedMessage, type TypedMessage } from "../../store/typed-messages.ts";
import { resolveThreadIdentity } from "../identity.ts";
import { actCardDetails, cardAnswer, exact, type CardAnswer } from "./card-reply.ts";
import { formatActReceipt, recordReceipt } from "../receipts.ts";

type Decision = CardAnswer | "escalate";
type Result = { id: string; state: HeldState; next: string };
const pending = (row: HeldAct) => row.state === "waiting" || row.state === "escalated";
export function createAuthority({ db, dataDir, identity, alwaysAsk, policy, changed, askChanged, opened, warn, receiptChanged }: {
  db: Database; dataDir: string; identity: PluginIdentity; alwaysAsk: () => string; policy?: () => GuardPolicy;
  changed: (threadId: ThreadId) => void; askChanged?: (id: string) => void;
  opened: (threadId: ThreadId, rollback?: boolean) => void; warn: (message: string) => void; receiptChanged?: (threadId: ThreadId) => void;
}) {
  useGrantDirectory(db, dataDir);
  const home = () => readHome(db)?.questId;
  const live = (threadId: ThreadId) => {
    const actor = resolveThreadIdentity(db, threadId);
    return actor?.state === "fenced" ? undefined : actor;
  };
  const cardThread = (row: HeldAct) => {
    const actor = live(row.actor);
    return actor?.job === "keeper" ? row.actor : actor ? readSlot(db, actor.questId)?.threadId : undefined;
  };
  const tool = `${identity.toolPrefix}grant`;
  function refresh(row: HeldAct) {
    if (row.cardThread) changed(row.cardThread);
    const ask = latestHeldAsk(db, row.id);
    if (ask) askChanged?.(ask.id);
  }

  function reconcile(row: HeldAct, at: number) {
    reconcileGrant(db, dataDir, row, at);
    const settled = readHeld(db, row.id);
    const state = settled?.state;
    if (state !== row.state) {
      refresh(row);
      if (settled?.refusal) receiptChanged?.(row.actor);
    }
    if (state !== "used" || row.state === "used" || !receiptChanged) return;
    try {
      const used = readGuardRecords(grantDirectory(dataDir, row.actor)).reverse().find(record => record.decision === "granted" && record.grantId === row.id);
      const decision = db.prepare<[QuestId, string], { at: number; detail: string }>(`
        SELECT at, detail FROM history WHERE quest_id = ? AND kind = 'held-act-approved'
        AND json_extract(detail, '$.id') = ? ORDER BY id DESC LIMIT 1`).get(row.questId, row.id);
      if (!used || !decision) return;
      const detail = JSON.parse(decision.detail);
      const consent = detail.consent === "words" || detail.consent === "reply" ? detail.consent : detail.issuer ? "keeper" : "card";
      const label = formatActReceipt(row.match.kind, consent, detail.sourceAt ?? decision.at, used.at);
      if (recordReceipt(db, { key: `act:${row.id}`, threadId: row.actor, label, at: used.at })) receiptChanged(row.actor);
    } catch {
      warn(`Tavern could not record the receipt for used grant ${row.id}.`);
    }
  }

  function announce(threadId: ThreadId) {
    const row = openCard(db, threadId);
    if (row) refresh(row);
    if (!row?.rollback) opened(threadId);
  }

  function audit(row: HeldAct, state: string, detail: object, at: number) {
    appendHistory(db, { questId: row.questId, at, kind: `held-act-${state}`, detail: { id: row.id, ...detail } });
  }

  function ensureAsk(row: HeldAct, threadId: ThreadId, at: number) {
    const previous = latestHeldAsk(db, row.id);
    if (previous && !previous.withdrawnReason && previous.threadId === threadId) return previous;
    const slot = readSlot(db, row.questId)!;
    const ask = insertAsk(db, {
      questId: row.questId, threadId, asker: slot.name, createdAt: at, heldActId: row.id,
      version: (previous?.version ?? 0) + 1, defaultAt: null, recommendation: null,
      question: row.match.effects.some(({ kind }) => kind === "production")
        ? "Approve a production or shared-state write?" : "Approve this exact act?",
      why: "Tavern held this act for your approval.",
      options: [{ label: RUN_ONCE, detail: "Allow only this act, once." }, { label: "Decline", detail: "Leave the act stopped." }],
      meanwhile: "The exact act stays stopped until you decide.",
    });
    if (previous) db.prepare("UPDATE asks SET replaced_by = ? WHERE id = ?").run(ask.id, previous.id);
    return ask;
  }

  function route(row: HeldAct, at: number) {
    if (row.approver === "user") {
      const threadId = cardThread(row);
      if (!threadId) return;
      if (threadId === row.cardThread) {
        if (!latestHeldAsk(db, row.id)) {
          const ask = ensureAsk(row, threadId, row.openedAt ?? at);
          askChanged?.(ask.id);
        }
        return;
      }
      if (openCard(db, threadId)) {
        const previous = latestHeldAsk(db, row.id);
        if (previous && !previous.withdrawnReason && previous.threadId === threadId) return;
        const ask = db.transaction(() => ensureAsk(row, threadId, at)).immediate();
        askChanged?.(ask.id);
        return;
      }
      db.transaction(() => {
        db.prepare("UPDATE held_acts SET card_thread_id = ?, card_opened_at = ? WHERE id = ?").run(threadId, at, row.id);
        ensureAsk(row, threadId, at);
      }).immediate();
      return threadId;
    }
    enqueueWake(db, { id: `held:${row.id}:${row.approver}`, questId: row.approver, kind: "held-act",
      event: `Approval requested for ${row.match.kind} on ${row.match.target} by ${row.actor}. Read the exact act with ${tool} (id ${row.id}).` }, at);
  }

  const repeat = (id: string) => `Repeat the original call exactly once. If its arguments are not in context, read ${tool} with id ${id}.`;

  function result(row: HeldAct): Result {
    const { id, state, approver } = row;
    const next = state === "approved" ? repeat(id)
      : pending(row) && approver === "user" ? `Wait for the user to choose ${RUN_ONCE} in ${cardThread(row) ?? "the Keeper thread"}.`
      : pending(row) ? `Wait for ${readSlot(db, approver as QuestId)?.threadId ?? "the Keeper"} to decide ${id}.`
      : `Leave the original call stopped (${state}).`;
    const needsReview = pending(row) && row.match.kind === "production" && !row.review && live(row.actor)?.job === "keeper";
    return { id, state, next: needsReview ? `Supply ${tool} with id and review {change, why, undo}. ${next}` : next };
  }

  function decideRow(row: HeldAct, decision: CardAnswer, at: number, issuer: ThreadId | null,
    check: string | null, message?: { threadId: ThreadId; value: TypedMessage; consent: "words" | "reply" }, wake = true, note?: string) {
    const state = decision === "approve" ? "approved" : "declined";
    db.prepare(`UPDATE held_acts SET state = ?, checked_by = ?, issued_by_thread_id = ?, grant_expiry = ? WHERE id = ?`)
      .run(state, check ?? row.check, issuer, state === "approved" ? at + GRANT_MS : null, row.id);
    audit(row, state, { issuer, check, ...(message ? {
      sourceThreadId: message.threadId, rowId: message.value.rowId, quote: message.value.text, sourceAt: message.value.at, consent: message.consent,
    } : {}) }, at);
    const ask = row.cardThread
      ? ensureAsk(row, row.cardThread, row.openedAt ?? at) : latestHeldAsk(db, row.id);
    if (ask) {
      applyAskAnswer(db, ask, { by: "user", surface: message ? "thread" : "card", at,
        text: decision === "approve" ? RUN_ONCE : "Decline", option: decision === "approve" ? 1 : 2,
        ...((note || message) && { note: note ?? message?.value.text }) }, false);
    }
    const subject = actCardDetails(row).summary ?? `${row.match.kind} on ${row.match.target}`;
    const outcome = state === "approved" ? `Approved once: ${subject}\n${repeat(row.id)}`
      : `Declined: ${subject}\nLeave the original call stopped. Act ID: ${row.id}.`;
    if (wake) enqueueWake(db, { id: `held-decision:${row.id}`, questId: row.questId, threadId: row.actor, kind: "held-decision",
      event: outcome + (note ? `\nNote: ${note}` : "") }, at);
    if (row.cardThread && row.cardThread !== row.actor && issuer === null) {
      enqueueWake(db, { id: `held-decision:${row.id}:keeper`, questId: row.questId, kind: "held-decision",
        event: `The user ${state === "approved" ? "approved once" : "declined"}: ${subject}\nAct ID: ${row.id}. Acting thread: ${row.actor}.${note ? `\nNote: ${note}` : ""}` }, at);
    }
    return readHeld(db, row.id)!;
  }

  function cite(row: HeldAct, threadId: ThreadId, messageId: string | undefined, at: number): TypedMessage | undefined {
    const message = messageId ? readTypedMessage(db, threadId, messageId, at) : newestTypedMessage(db, threadId, at);
    const operation = message && boundConsent(row.match, message, policy?.());
    if (message && operation && rememberConsent(db, row.questId, threadId, message.rowId, operation)) return message;
  }

  function request(actor: ThreadId, digest: string, messageId?: string, details?: KeeperReview): Result {
    if (!live(actor)) throw new Error("Only an active Tavern thread can request a grant.");
    const receipt = readGuardRecords(grantDirectory(dataDir, actor)).reverse().find((entry) => entry.match.act.digest === digest);
    if (!receipt || receipt.threadId !== actor || receipt.decision !== "held" || !receipt.recordId || !isHeld(receipt.match)) {
      throw new Error("No matching Pi hold for this thread. Leave the call stopped.");
    }
    if (details && (live(actor)?.job !== "keeper" || receipt.match.kind !== "production" || messageId)) {
      throw new Error("Only the acting Keeper can add a review to its own production or shared-state hold.");
    }
    const requested = register(receipt, messageId);
    return details ? review(actor, requested.id, details) : requested;
  }

  function review(actor: ThreadId, id: string, details: KeeperReview): Result {
    const value = keeperReview.parse(details);
    const updated = db.transaction(() => {
      const row = readHeld(db, id);
      if (!row || row.actor !== actor || live(actor)?.job !== "keeper" || !pending(row) || row.match.kind !== "production") {
        throw new Error("Only the acting Keeper can add a review to its own open production or shared-state hold.");
      }
      db.prepare("UPDATE held_acts SET keeper_review = ? WHERE id = ?").run(JSON.stringify(value), id);
      audit(row, "reviewed", { actor, review: value }, Date.now());
      return readHeld(db, id)!;
    }).immediate();
    refresh(updated);
    return result(updated);
  }

  function register(receipt: GuardRecord, messageId?: string): Result {
    const { threadId: actor, match, recordId } = receipt;
    const member = live(actor);
    if (!member || !recordId || !isHeld(match)) throw new Error("No active Tavern hold.");
    const at = Date.now();
    const previous = approvedForCall(db, actor, match.act.digest);
    if (previous) reconcile(previous, at);
    let openedThread: ThreadId | undefined;
    let rollbackThread: ThreadId | undefined;
    const row = db.transaction(() => {
      const nextKeeper = member.job !== "keeper" ? member.questId : member.questKind === "home" ? undefined : home();
      const approver = approverFor(match, alwaysAsk(), nextKeeper);
      const command = replayInvocation(match);
      const rollback = match.effects.some(effect => effect.kind === "production") &&
        command.toolName === "bash" && typeof command.input.command === "string"
        ? recordedRollback(db, member.questId, command.input.command) : undefined;
      const { row, inserted } = getOrInsertHeld(db, member.questId, actor, recordId, match, approver, receipt.at, rollback);
      if (!inserted && !pending(row)) return row;
      if (inserted) audit(row, "waiting", { actor, approver, kind: match.kind, target: match.target }, at);
      const proof = cite(row, actor, messageId, at);
      if (proof) return decideRow(row, "approve", at, null, null, { threadId: actor, value: proof, consent: "words" }, false);
      if (inserted) {
        openedThread = route(row, at);
        if (row.rollback) rollbackThread = cardThread(row);
      }
      return row;
    }).immediate();
    publishGrant(dataDir, row, at);
    if (openedThread) announce(openedThread);
    if (rollbackThread) opened(rollbackThread, true);
    if (row.cardThread && row.state === "approved") refresh(row);
    return result(row);
  }

  function canCheck(row: HeldAct, threadId: ThreadId, hasCitation: boolean): boolean {
    if (row.actor === threadId || !live(threadId) || !live(row.actor)) return false;
    if (row.approver !== "user" && readSlot(db, row.approver)?.threadId === threadId) return true;
    const actor = live(row.actor);
    return hasCitation && actor?.job !== "keeper" && cardThread(row) === threadId;
  }

  function inspect(threadId: ThreadId, id: string): string {
    const row = readHeld(db, id);
    if (!row || (row.actor !== threadId && !canCheck(row, threadId, true))) throw new Error("That hold is not assigned to this thread.");
    return JSON.stringify({ ...result(row), tool: row.match.act.type === "tool" ? row.match.act.toolName : "bash",
      exact: exact(row), cwd: row.match.act.cwd, target: row.match.target, check: row.check, review: row.review,
      invocation: replayInvocation(row.match) });
  }

  function decide(threadId: ThreadId, id: string, decision: Decision, check?: string, messageId?: string): Result {
    const at = Date.now();
    let opened: ThreadId | undefined;
    const output = db.transaction(() => {
      const row = readHeld(db, id);
      if (!row || !pending(row) || !canCheck(row, threadId, Boolean(messageId))) {
        throw new Error("Only the assigned approver can decide this hold.");
      }
      if (decision === "approve" && messageId) {
        const actor = live(row.actor);
        if (!actor || actor.job === "keeper" || cardThread(row) !== threadId) throw new Error("Only a worker's Keeper can cite a message for it.");
        const proof = cite(row, threadId, messageId, at);
        if (!proof) throw new Error("That message does not grant this exact act.");
        return decideRow(row, decision, at, threadId, null, { threadId, value: proof, consent: "words" });
      }
      if (row.approver === "user" || !check?.trim()) throw new Error("A Keeper decision needs a check and must not replace a user approval.");
      if (decision !== "escalate") return decideRow(row, decision, at, threadId, check);
      const homeQuest = home();
      const approver = homeQuest && homeQuest !== row.approver ? homeQuest : "user";
      db.prepare("UPDATE held_acts SET approver = ?, state = 'escalated', checked_by = ? WHERE id = ?").run(approver, check, id);
      audit(row, "escalated", { threadId, approver, check }, at);
      const updated = readHeld(db, id)!;
      opened = route(updated, at);
      return updated;
    }).immediate();
    publishGrant(dataDir, output, at);
    if (opened) announce(opened);
    if (output.cardThread && !pending(output)) refresh(output);
    return result(output);
  }

  function card(threadId: ThreadId) {
    const row = openCard(db, threadId);
    if (!row || cardThread(row) !== threadId) return null;
    const { state: _state, expiresAt: _expiresAt, ...details } = actCardDetails(row);
    return { id: row.id, ...details, runLabel: RUN_ONCE as typeof RUN_ONCE };
  }

  function answerCard(threadId: ThreadId, id: string, decision: CardAnswer, message?: TypedMessage): boolean {
    const at = Date.now();
    const output = db.transaction(() => {
      const row = openCard(db, threadId);
      if (!row || row.id !== id || cardThread(row) !== threadId) return;
      if (message && (!row.match.effects.some(({ kind }) => kind === "production") || row.openedAt === null || message.at <= row.openedAt)) return;
      return decideRow(row, decision, at, null, null, message ? { threadId, value: message, consent: "reply" } : undefined);
    }).immediate();
    if (!output) return false;
    publishGrant(dataDir, output, at);
    refresh(output);
    return true;
  }

  function answerAsk(id: string, version: number, decision: CardAnswer, note?: string) {
    const at = Date.now();
    const output = db.transaction(() => {
      const ask = requireOpenAsk(db, id, version);
      const row = ask.heldActId ? readHeld(db, ask.heldActId) : undefined;
      if (!row || !pending(row) || row.approver !== "user" || cardThread(row) !== ask.threadId ||
          (row.cardThread && row.cardThread !== ask.threadId) || latestHeldAsk(db, row.id)?.id !== ask.id) {
        throw new AskRefusal("This exact-act card is no longer open in this thread.");
      }
      return decideRow({ ...row, cardThread: ask.threadId }, decision, at, null, null, undefined, true, note);
    }).immediate();
    publishGrant(dataDir, output, at);
    refresh(output);
  }

  function reply(threadId: ThreadId, rowId: string, text: string) {
    const answer = cardAnswer(text);
    const current = answer && openCard(db, threadId);
    if (!answer || !current) return;
    const message = readTypedMessage(db, threadId, rowId, Date.now());
    if (message) answerCard(threadId, current.id, answer, message);
  }

  function sweep() {
    drainProductionHolds(dataDir, (entry) => {
      if (live(entry.threadId)) register(entry);
    }, warn);
    const at = Date.now();
    for (const { id } of holdsForSweep(db)) {
      try {
        const row = readHeld(db, id);
        if (!row) continue;
        if (row.state === "approved") {
          reconcile(row, at);
          continue;
        }
        const old = latestHeldAsk(db, row.id);
        const actor = live(row.actor);
        const assignedThread = row.cardThread ?? old?.threadId;
        if (!actor || (assignedThread && cardThread(row) !== assignedThread)) {
          const next = db.transaction(() => {
            db.prepare("UPDATE held_acts SET card_thread_id = NULL, card_opened_at = NULL, state = ? WHERE id = ?")
              .run(actor ? row.state : "expired", row.id);
            if (old && actor) withdrawAsk(db, old, "The Keeper changed.", at);
            return actor && route(readHeld(db, row.id)!, at);
          }).immediate();
          refresh(row);
          if (old) askChanged?.(old.id);
          if (next) announce(next);
        } else {
          const next = route(row, at);
          if (next) announce(next);
        }
      } catch (error) {
        warn(`Tavern could not reconcile hold ${id} (${(error as Error)?.name ?? "error"})`);
      }
    }
  }

  return { request, review, inspect, decide, card, answerAsk, reply, sweep };
}

export type Authority = ReturnType<typeof createAuthority>;
