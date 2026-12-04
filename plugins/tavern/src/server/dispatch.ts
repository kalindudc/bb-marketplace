import type { MessageDispatchHookContext, MessageDispatchHookDecision } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { AskRefusal, threadAnswer } from "../core/ask.ts";
import { mightBindConsent } from "../core/binding.ts";
import type { ThreadId } from "../core/ids.ts";
import type { Database } from "../store/db.ts";
import { openCard } from "../store/held-acts.ts";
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
      if (owner && owner.state !== "fenced") {
        if (context.queuedMessages.length === 0 && onTyped) {
          const [inline] = classifyDispatch(context);
          if (inline.kind === "typed" && inline.text.trim() && !pause?.wait(context)) {
            const at = now();
            if ((onAskReply && threadAnswer(inline.text)) || mightBindConsent(inline.text) || (cardAnswer(inline.text) && openCard(db, threadId))) {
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
              if (typed && onAskReply && threadAnswer(text)) {
                // An answer or note is not a source of exact-act consent.
                if (write(rowId, at)) {
                  try { onAskReply(threadId, text, at); }
                  catch (error) {
                    if (!(error instanceof AskRefusal)) throw error;
                    refusal = error;
                  }
                }
              } else if (write(rowId, at, typed ? { text, lastAssistantText: lastAssistantText(threadId, at) } : undefined) && typed) {
                fresh.push({ rowId, at, text });
              }
            }
          });
          // BB can show a refusal for the dispatch attempt, not for an individual queued row.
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
