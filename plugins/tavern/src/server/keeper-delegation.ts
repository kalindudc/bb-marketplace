import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ThreadId } from "../core/ids.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { readQuest } from "../store/quests.ts";
import { sendAgentMessage } from "./agent-message.ts";
import { resolveThreadIdentity } from "./identity.ts";
import type { createStandingAccess } from "./live-standing.ts";

const kind = "keeper-committed-without-smith";
const contract = defineRpcContract({
  "keeper.commit": {
    input: z.strictObject({ threadId: z.string().min(1).max(128), token: z.string().regex(/^[0-9a-f]{64}$/) }),
    output: z.strictObject({ recorded: z.boolean() }),
  },
});

export function registerKeeperDelegation(bb: BbPluginApi, db: Database, access: ReturnType<typeof createStandingAccess>) {
  const hasSmith = db.prepare("SELECT 1 FROM workers WHERE quest_id = ? AND job = 'smith' LIMIT 1");
  const alreadyRecorded = db.prepare("SELECT 1 FROM history WHERE quest_id = ? AND kind = ? LIMIT 1");
  const record = db.transaction((threadId: ThreadId) => {
    const actor = resolveThreadIdentity(db, threadId);
    if (actor?.job !== "keeper" || actor.state !== "current" || actor.questKind !== "quest") return false;
    const { questId, name } = actor;
    if (readQuest(db, questId)?.state !== "open" || hasSmith.get(questId) || alreadyRecorded.get(questId, kind)) return false;
    appendHistory(db, { questId, at: Date.now(), kind, detail: { threadId, name } });
    return true;
  });
  bb.rpc.register(contract, {
    async "keeper.commit"({ threadId, token }, { experimental_caller }) {
      if (experimental_caller.kind !== "client" || !await access.permits(threadId, token)) return { recorded: false };
      if (!record.immediate(threadId)) return { recorded: false };
      void sendAgentMessage(input => bb.sdk.threads.send(input), threadId, [
        "You made a commit without a Smith. If the remaining changes span files or repos or need a pull request, hire a Smith. Hire a Warden to check this commit.",
      ], () => bb.log.warn("Tavern queued the delegation reminder because this turn could not be steered."))
        .catch(() => bb.log.warn("Tavern could not deliver the delegation reminder."));
      return { recorded: true };
    },
  });
}
