import type { MessageDispatchHookContext, MessageDispatchHookDecision } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { AskRefusal } from "../core/ask.ts";
import { isAskReply } from "./asks.ts";
import { mightBindConsent } from "../core/binding.ts";
import type { ThreadId } from "../core/ids.ts";
import type { Database } from "../store/db.ts";
import { openCard } from "../store/held-acts.ts";
import { appendHistory } from "../store/history.ts";
import { enqueueWake } from "../store/outbox.ts";
import { readQuest } from "../store/quests.ts";
import { recordDispatchRows } from "../store/typed-messages.ts";
import { cardAnswer } from "./guard/card-reply.ts";
import type { PauseControl } from "./guard/pause.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { classifyDispatch } from "./provenance.ts";
import { reopenQuest } from "./quests.ts";

export function reopenOnTypedDispatch(db: Database, context: MessageDispatchHookContext, now: () => number): void {
  const threadId = context.thread.id;
  const owner = resolveThreadIdentity(db, threadId);
  if (owner?.job !== "keeper" || owner.state !== "current" || owner.questKind !== "quest") return;
  for (const row of classifyDispatch(context)) {
    if (row.kind === "typed" && row.text.trim()) {
      const at = now();
      reopenQuest(db, owner.questId, threadId, at, row.at ?? at);
    }
  }
}

export function createDispatchHandler(
  db: Database,
  lastAssistantText: (threadId: ThreadId, before: number) => string | null,
  now: () => number,
  reportError: (error: unknown) => void,
  pause?: PauseControl,
  onTyped?: (threadId: ThreadId, rowId: string, text: string, at: number) => void,
  onAskReply?: (threadId: ThreadId, text: string, at: number) => void,
) {
  return (context: MessageDispatchHookContext): MessageDispatchHookDecision => {
    const threadId = context.thread.id;
    try {
      const owner = resolveThreadIdentity(db, threadId);
      if (owner?.job === "keeper" && owner.state === "fenced" && readQuest(db, owner.questId)?.state === "open") {
        const at = now();
        if (!context.queuedMessages.length) {
          const [row] = classifyDispatch(context);
          if (row.kind === "typed" && row.text.trim()) {
            return { action: "wait", reason: "Tavern is forwarding this message to the current Keeper.", sendAt: at };
          }
          return pause?.wait(context) ?? { action: "proceed" };
        }
        recordDispatchRows(db, owner.questId, threadId, at, (seen, write) => {
          for (const row of classifyDispatch(context, seen)) {
            if (row.kind !== "typed" || !row.text.trim() || row.rowId === null || row.at === null || !write(row.rowId, row.at)) continue;
            const id = `former-keeper:${threadId}:${row.rowId}`;
            if (enqueueWake(db, { id, questId: owner.questId, kind: "ask-message",
              event: `Forwarded from former Keeper thread ${threadId} (approves nothing; full message in ledger history): ${row.text}` }, at)) {
              appendHistory(db, { questId: owner.questId, at, kind: "former-keeper-message",
                detail: { threadId, rowId: row.rowId, text: row.text } });
            }
          }
        });
      }
      if (owner && owner.state !== "fenced") {
        if (context.queuedMessages.length === 0 && onTyped) {
          const [inline] = classifyDispatch(context);
          if (inline.kind === "typed" && inline.text.trim() && !pause?.wait(context)) {
            const at = now();
            if ((onAskReply && isAskReply(db, threadId, inline.text)) || mightBindConsent(inline.text) || (cardAnswer(inline.text) && openCard(db, threadId))) {
              // Give consent a stable row ID even when BB would have dispatched inline.
              return { action: "wait", reason: "Tavern is recording this message.", sendAt: at };
            }
            recordDispatchRows(db, owner.questId, threadId, at, (_seen, write) => {
              write(`inline:${randomUUID()}`, at, { text: inline.text, lastAssistantText: null });
            });
          }
        }
        if (context.queuedMessages.length > 0) {
          const fresh: { rowId: string; at: number; text: string }[] = [];
          let refusal: AskRefusal | undefined;
          recordDispatchRows(db, owner.questId, threadId, now(), (seen, write) => {
            for (const { rowId, at, kind, text } of classifyDispatch(context, seen)) {
              if (rowId === null || at === null || kind === "reattempt") continue;
              const typed = kind === "typed" && Boolean(text.trim());
              if (typed && onAskReply && isAskReply(db, threadId, text)) {
                // An answer or note is not a source of exact-act consent.
                if (write(rowId, at)) {
                  try { onAskReply(threadId, text, at); }
                  catch (error) {
                    if (!(error instanceof AskRefusal)) throw error;
                    if (context.queuedMessages.length === 1) refusal = error;
                    else enqueueWake(db, {
                      id: `ask-refusal:${threadId}:${rowId}`, questId: owner.questId, threadId,
                      kind: "ask-refusal", event: error.message.replace(/[\r\n]+/g, " "),
                    }, now());
                  }
                }
              } else if (write(rowId, at, typed ? { text, lastAssistantText: lastAssistantText(threadId, at) } : undefined) && typed) {
                fresh.push({ rowId, at, text });
              }
            }
          });
          // A batch keeps its valid rows; the outbox replies separately to each refusal.
          if (refusal) return { action: "reject", message: refusal.message };
          for (const { rowId, at, text } of fresh) onTyped?.(threadId, rowId, text, at);
        }
      }
    } catch (error) {
      reportError(error);
    }
    return pause?.wait(context) ?? { action: "proceed" };
  };
}
