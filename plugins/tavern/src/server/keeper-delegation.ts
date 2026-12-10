import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ThreadId } from "../core/ids.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { readQuest } from "../store/quests.ts";
import { sendAgentMessage } from "./agent-message.ts";
import { resolveThreadIdentity } from "./identity.ts";
import type { createStandingAccess } from "./live-standing.ts";

const commitKind = "keeper-committed-without-smith";
const delegateKind = "keeper-delegation-redirected";
const redirect = z.enum(["schedule-wake", "cancel-wake", "ask"]);
type HistoryKind = typeof commitKind | typeof delegateKind | `keeper-${z.output<typeof redirect>}-redirected`;
const receipt = {
  input: z.strictObject({ threadId: z.string().min(1).max(128), token: z.string().regex(/^[0-9a-f]{64}$/) }),
  output: z.strictObject({ recorded: z.boolean() }),
};
const contract = defineRpcContract({
  "keeper.commit": { ...receipt, input: receipt.input.extend({ sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/).optional() }) },
  "keeper.delegate": { ...receipt, input: receipt.input.extend({ redirect: redirect.optional() }) },
});

export function registerKeeperDelegation(bb: BbPluginApi, db: Database, access: ReturnType<typeof createStandingAccess>, identity: PluginIdentity) {
  const hasSmith = db.prepare("SELECT 1 FROM workers WHERE quest_id = ? AND job = 'smith' LIMIT 1");
  const alreadyRecorded = db.prepare("SELECT 1 FROM history WHERE quest_id = ? AND kind = ? LIMIT 1");
  const record = db.transaction((threadId: ThreadId, kind: HistoryKind) => {
    const actor = resolveThreadIdentity(db, threadId);
    if (actor?.job !== "keeper" || actor.state !== "current") return false;
    const { questId, name, questKind } = actor;
    if (alreadyRecorded.get(questId, kind)) return false;
    if (kind === commitKind && (questKind !== "quest" || readQuest(db, questId)?.state !== "open" || hasSmith.get(questId))) return false;
    const tool = identity.toolPrefix + (questKind === "home" ? "start" : "hire");
    appendHistory(db, { questId, at: Date.now(), kind, detail: { threadId, name, ...(kind === delegateKind && { tool }) } });
    return true;
  });
  const commit = db.transaction((threadId: ThreadId, sha: string) => {
    const actor = resolveThreadIdentity(db, threadId);
    if (!actor || actor.job === "descendant" || actor.state === "fenced") return false;
    const kind = actor.job === "keeper" ? "keeper-commit" : "worker-commit";
    const { questId } = actor;
    if (db.prepare(`SELECT 1 FROM history WHERE quest_id = ? AND kind = ? AND json_extract(detail, '$.sha') = ?
      AND json_extract(detail, '$.threadId') = ?`).get(questId, kind, sha, threadId)) return false;
    appendHistory(db, { questId, kind, at: Date.now(), detail: { threadId, sha } });
    return true;
  }).immediate;
  bb.rpc.register(contract, {
    async "keeper.delegate"({ threadId, token, redirect }, { experimental_caller }) {
      if (experimental_caller.kind !== "client" || !await access.permits(threadId, token)) return { recorded: false };
      return { recorded: record.immediate(threadId, redirect ? `keeper-${redirect}-redirected` : delegateKind) };
    },
    async "keeper.commit"({ threadId, token, sha }, { experimental_caller }) {
      if (experimental_caller.kind !== "client" || !await access.permits(threadId, token)) return { recorded: false };
      const recorded = sha ? commit(threadId, sha) : false;
      if (!record.immediate(threadId, commitKind)) return { recorded };
      void sendAgentMessage(input => bb.sdk.threads.send(input), threadId, [
        "You made a commit without a Smith. If the remaining changes span files or repos or need a pull request, hire a Smith. Hire a Warden to check this commit.",
      ], () => bb.log.warn("Tavern queued the delegation reminder because this turn could not be steered."))
        .catch(() => bb.log.warn("Tavern could not deliver the delegation reminder."));
      return { recorded: true };
    },
  });
}
