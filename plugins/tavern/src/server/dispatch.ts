import type { MessageDispatchHookContext, MessageDispatchHookDecision } from "@get-bb/plugin-sdk";
import type { ThreadId } from "../core/ids.ts";
import type { Database } from "../store/db.ts";
import { recordDispatchRows } from "../store/typed-messages.ts";
import type { PauseControl } from "./guard/pause.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { classifyDispatch } from "./provenance.ts";

export function createDispatchHandler(
  db: Database,
  lastAssistantText: (threadId: ThreadId, before: number) => string | null,
  now: () => number,
  reportError: (error: unknown) => void,
  pause?: PauseControl,
) {
  return (context: MessageDispatchHookContext): MessageDispatchHookDecision => {
    const threadId = context.thread.id;
    try {
      const owner = resolveThreadIdentity(db, threadId);
      if (owner && !(owner.job === "keeper" && owner.state === "fenced")) {
        // An inline pass has no stable row id and may be repeated as a queued row.
        if (context.queuedMessages.length > 0) {
          recordDispatchRows(db, owner.questId, threadId, now(), (seen, write) => {
            for (const { rowId, at, kind, text } of classifyDispatch(context, seen)) {
              if (rowId === null || at === null || kind === "reattempt") continue;
              write(rowId, at, kind === "typed" && text.trim()
                ? { text, lastAssistantText: lastAssistantText(threadId, at) }
                : undefined);
            }
          });
        }
      }
    } catch (error) {
      reportError(error);
    }
    return pause?.wait(context) ?? { action: "proceed" };
  };
}
