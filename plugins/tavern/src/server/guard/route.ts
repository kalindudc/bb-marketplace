import { boundConsent } from "../../core/binding.ts";
import { approverFor, isHeld, type HeldState } from "../../core/held-acts.ts";
import type { QuestId, ThreadId } from "../../core/ids.ts";
import { drainProductionHolds, grantDirectory, readGuardRecords, type GuardRecord } from "../../guard/grants-file.ts";
import type { PluginIdentity } from "../../plugin-id.ts";
import type { Database } from "../../store/db.ts";
import { GRANT_MS, publishGrant, reconcileGrant, useGrantDirectory } from "../../store/grants.ts";
import { approvedForCall, getOrInsertHeld, holdsForSweep, openCard, readHeld, rememberConsent, type HeldAct } from "../../store/held-acts.ts";
import { appendHistory } from "../../store/history.ts";
import { enqueueWake } from "../../store/outbox.ts";
import { readSlot } from "../../store/slots.ts";
import { newestTypedMessage, readTypedMessage, type TypedMessage } from "../../store/typed-messages.ts";
import { resolveThreadIdentity } from "../identity.ts";
import { cardAnswer, RUN_ONCE, type CardAnswer } from "./card-reply.ts";

type Decision = CardAnswer | "escalate";
type Result = { id: string; state: HeldState; next: string };
const pending = (row: HeldAct) => row.state === "waiting" || row.state === "escalated";
const exact = ({ match }: HeldAct) => match.shell?.source ?? (match.act.type === "tool"
  ? `${match.act.toolName} ${JSON.stringify(match.act.input)}` : match.act.source);

export function createAuthority({ db, dataDir, identity, alwaysAsk, changed, opened, warn }: {
  db: Database; dataDir: string; identity: PluginIdentity; alwaysAsk: () => string;
  changed: (threadId: ThreadId) => void; opened: (threadId: ThreadId) => void; warn: (message: string) => void;
}) {
  useGrantDirectory(db, dataDir);
  const home = () => db.prepare<[], { id: QuestId }>("SELECT quest_id AS id FROM quests WHERE kind = 'home'").get()?.id;
  const live = (threadId: ThreadId) => {
    const actor = resolveThreadIdentity(db, threadId);
    return actor?.state === "fenced" ? undefined : actor;
  };
  const cardThread = (row: HeldAct) => {
    const actor = live(row.actor);
    return actor?.job === "keeper" ? row.actor : actor ? readSlot(db, actor.questId)?.threadId : undefined;
  };
  const tool = `${identity.toolPrefix}grant`;
  function announce(threadId: ThreadId) {
    changed(threadId);
    opened(threadId);
  }

  function audit(row: HeldAct, state: string, detail: object, at: number) {
    appendHistory(db, { questId: row.questId, at, kind: `held-act-${state}`, detail: { id: row.id, ...detail } });
  }

  function route(row: HeldAct, at: number) {
    if (row.approver === "user") {
      const threadId = cardThread(row);
      if (!threadId || threadId === row.cardThread || openCard(db, threadId)) return;
      db.prepare("UPDATE held_acts SET card_thread_id = ?, card_opened_at = ? WHERE id = ?").run(threadId, at, row.id);
      return threadId;
    }
    enqueueWake(db, { id: `held:${row.id}:${row.approver}`, questId: row.approver, kind: "held-act",
      event: `Approval requested for ${row.match.kind} on ${row.match.target} by ${row.actor}. Read the exact act with ${tool} (id ${row.id}).` }, at);
  }

  function result(row: HeldAct): Result {
    const { id, state, approver } = row;
    const next = state === "approved" ? "Repeat the original call exactly once."
      : pending(row) && approver === "user" ? `Wait for the user to choose ${RUN_ONCE} in ${cardThread(row) ?? "the Keeper thread"}.`
      : pending(row) ? `Wait for ${readSlot(db, approver as QuestId)?.threadId ?? "the Keeper"} to decide ${id}.`
      : `Leave the original call stopped (${state}).`;
    return { id, state, next };
  }

  function decideRow(row: HeldAct, decision: CardAnswer, at: number, issuer: ThreadId | null,
    check: string | null, message?: { threadId: ThreadId; value: TypedMessage }, wake = true) {
    const state = decision === "approve" ? "approved" : "declined";
    db.prepare(`UPDATE held_acts SET state = ?, checked_by = ?, issued_by_thread_id = ?, grant_expiry = ? WHERE id = ?`)
      .run(state, check ?? row.check, issuer, state === "approved" ? at + GRANT_MS : null, row.id);
    audit(row, state, { issuer, check, ...(message ? {
      sourceThreadId: message.threadId, rowId: message.value.rowId, quote: message.value.text,
    } : {}) }, at);
    if (wake) enqueueWake(db, { id: `held-decision:${row.id}`, questId: row.questId, threadId: row.actor, kind: "held-decision",
      event: state === "approved" ? `Act ${row.id} is approved. Repeat the original call exactly once.`
        : `Act ${row.id} was declined. Leave the original call stopped.` }, at);
    return readHeld(db, row.id)!;
  }

  function cite(row: HeldAct, threadId: ThreadId, messageId: string | undefined, at: number): TypedMessage | undefined {
    const message = messageId ? readTypedMessage(db, threadId, messageId, at) : newestTypedMessage(db, threadId, at);
    const operation = message && boundConsent(row.match, message);
    if (message && operation && rememberConsent(db, row.questId, threadId, message.rowId, operation)) return message;
  }

  function request(actor: ThreadId, digest: string, messageId?: string): Result {
    if (!live(actor)) throw new Error("Only an active Tavern thread can request a grant.");
    const receipt = readGuardRecords(grantDirectory(dataDir, actor)).reverse().find((entry) => entry.match.act.digest === digest);
    if (!receipt || receipt.threadId !== actor || receipt.decision !== "held" || !receipt.recordId || !isHeld(receipt.match)) {
      throw new Error("No matching Pi hold for this thread. Leave the call stopped.");
    }
    return register(receipt, messageId);
  }

  function register(receipt: GuardRecord, messageId?: string): Result {
    const { threadId: actor, match, recordId } = receipt;
    const member = live(actor);
    if (!member || !recordId || !isHeld(match)) throw new Error("No active Tavern hold.");
    const at = Date.now();
    const previous = approvedForCall(db, actor, match.act.digest);
    if (previous) reconcileGrant(db, dataDir, previous, at);
    let opened: ThreadId | undefined;
    const row = db.transaction(() => {
      const nextKeeper = member.job !== "keeper" ? member.questId : member.questKind === "home" ? undefined : home();
      const approver = approverFor(match, alwaysAsk(), nextKeeper);
      const { row, inserted } = getOrInsertHeld(db, member.questId, actor, recordId, match, approver);
      if (!inserted && !pending(row)) return row;
      if (inserted) audit(row, "waiting", { actor, approver, kind: match.kind, target: match.target }, at);
      const proof = cite(row, actor, messageId, at);
      if (proof) return decideRow(row, "approve", at, null, null, { threadId: actor, value: proof }, false);
      if (inserted) opened = route(row, at);
      return row;
    }).immediate();
    publishGrant(dataDir, row, at);
    if (opened) announce(opened);
    if (row.cardThread && row.state === "approved") changed(row.cardThread);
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
      exact: exact(row), cwd: row.match.act.cwd, target: row.match.target, check: row.check });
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
        return decideRow(row, decision, at, threadId, null, { threadId, value: proof });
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
    if (output.cardThread && !pending(output)) changed(output.cardThread);
    return result(output);
  }

  function card(threadId: ThreadId) {
    const row = openCard(db, threadId);
    return row && cardThread(row) === threadId ? {
      id: row.id, kind: row.match.kind, target: row.match.target, command: exact(row), cwd: row.match.act.cwd,
      check: row.check, actor: row.actor, runLabel: RUN_ONCE as typeof RUN_ONCE, canReply: row.match.effects.some(({ kind }) => kind === "production"),
    } : null;
  }

  function answerCard(threadId: ThreadId, id: string, decision: CardAnswer, message?: TypedMessage): boolean {
    const at = Date.now();
    const output = db.transaction(() => {
      const row = openCard(db, threadId);
      if (!row || row.id !== id || cardThread(row) !== threadId) return;
      if (message && (!row.match.effects.some(({ kind }) => kind === "production") || row.openedAt === null || message.at <= row.openedAt)) return;
      return decideRow(row, decision, at, null, null, message ? { threadId, value: message } : undefined);
    }).immediate();
    if (!output) return false;
    publishGrant(dataDir, output, at);
    changed(threadId);
    return true;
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
        if (row.state === "approved") reconcileGrant(db, dataDir, row, at);
        else if (!live(row.actor) || (row.cardThread && cardThread(row) !== row.cardThread)) {
          const actor = live(row.actor);
          db.prepare("UPDATE held_acts SET card_thread_id = NULL, card_opened_at = NULL, state = ? WHERE id = ?")
            .run(actor ? row.state : "expired", row.id);
          if (row.cardThread) changed(row.cardThread);
          const next = actor && route(readHeld(db, row.id)!, at);
          if (next) announce(next);
        } else if (!row.cardThread) {
          const next = route(row, at);
          if (next) announce(next);
        }
      } catch (error) {
        warn(`Tavern could not reconcile hold ${id} (${(error as Error)?.name ?? "error"})`);
      }
    }
  }

  return { request, inspect, decide, card, answerCard, reply, sweep };
}

export type Authority = ReturnType<typeof createAuthority>;
