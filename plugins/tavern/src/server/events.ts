import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ThreadId } from "../core/ids.ts";
import type { Database } from "../store/db.ts";
import { resolveThreadIdentity } from "./identity.ts";

export function observeAssistantText(bb: BbPluginApi, db: Database, now: () => number = Date.now) {
  const replies = new Map<ThreadId, { at: number; text: string }>();
  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    const owner = resolveThreadIdentity(db, thread.id);
    if (!owner || (owner.job === "keeper" && owner.state === "fenced") || lastAssistantText === null) {
      replies.delete(thread.id);
      return;
    }
    replies.set(thread.id, { at: now(), text: lastAssistantText });
  });
  bb.events.on("thread.archived", ({ thread }) => { replies.delete(thread.id); });
  bb.events.on("thread.deleted", ({ thread }) => { replies.delete(thread.id); });

  return (threadId: ThreadId, before: number): string | null => {
    const reply = replies.get(threadId);
    return reply && reply.at < before ? reply.text : null;
  };
}
