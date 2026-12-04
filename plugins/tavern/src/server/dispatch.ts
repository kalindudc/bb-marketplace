import type { MessageDispatchHookContext, MessageDispatchHookDecision } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { mightBindConsent } from "../core/binding.ts";
import type { ThreadId } from "../core/ids.ts";
import type { Database } from "../store/db.ts";
import { openCard } from "../store/held-acts.ts";
import { recordDispatchRows } from "../store/typed-messages.ts";
import { cardAnswer } from "./guard/card-reply.ts";
import type { PauseControl } from "./guard/pause.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { classifyDispatch } from "./provenance.ts";

export function createDispatchHandler(
  db: Database,
  lastAssistantText: (threadId: ThreadId, before: number) => string | null,
  now: () => number,
  reportError: (error: unknown) => void,
  pause?: PauseControl,
  onTyped?: (threadId: ThreadId, rowId: string, text: string, at: number) => void,
) {
  return (context: MessageDispatchHookContext): MessageDispatchHookDecision => {
    const threadId = context.thread.id;
    try {
      const owner = resolveThreadIdentity(db, threadId);
      if (owner && !(owner.job === "keeper" && owner.state === "fenced")) {
        if (context.queuedMessages.length === 0 && onTyped) {
          const [inline] = classifyDispatch(context);
          if (inline.kind === "typed" && inline.text.trim() && !pause?.wait(context)) {
            const at = now();
            if (mightBindConsent(inline.text) || (cardAnswer(inline.text) && openCard(db, threadId))) {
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
          recordDispatchRows(db, owner.questId, threadId, now(), (seen, write) => {
            for (const { rowId, at, kind, text } of classifyDispatch(context, seen)) {
              if (rowId === null || at === null || kind === "reattempt") continue;
              if (write(rowId, at, kind === "typed" && text.trim()
                ? { text, lastAssistantText: lastAssistantText(threadId, at) }
                : undefined)) fresh.push({ rowId, at, text });
            }
          });
          for (const { rowId, at, text } of fresh) onTyped?.(threadId, rowId, text, at);
        }
      }
    } catch (error) {
      reportError(error);
    }
    return pause?.wait(context) ?? { action: "proceed" };
  };
}
