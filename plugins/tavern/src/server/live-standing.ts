import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { replayInvocation, type HeldMatch, type HeldState } from "../core/held-acts.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { journalOrder } from "../core/journal.ts";
import { LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import { renderStanding, type Standing } from "../core/live-standing.ts";
import { grantDirectory, grantUsed, guardFenced } from "../guard/grants-file.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { Database } from "../store/db.ts";
import { homeQuestStanding } from "../store/home-quests.ts";
import type { JournalStore } from "../store/journal.ts";
import { readStandingAsks } from "../store/ledger.ts";
import { readPlan } from "../store/plans.ts";
import { readQuest } from "../store/quests.ts";
import { readSlot } from "../store/slots.ts";
import { nextWake } from "../store/wakes.ts";
import { readWorker, workerBrief } from "../store/workers.ts";
import { resolveThreadIdentity } from "./identity.ts";

export function createStandingAccess(kv: BbPluginApi["storage"]["kv"]) {
  let key: Promise<string> | undefined;
  async function token(threadId: ThreadId) {
    key ??= (async () => {
      const stored = await kv.get<string>("standing-key");
      if (stored) return stored;
      const secret = randomBytes(32).toString("hex");
      await kv.set("standing-key", secret);
      return secret;
    })().catch(error => { key = undefined; throw error; });
    return createHmac("sha256", await key).update(threadId).digest("hex");
  }
  return {
    token,
    async permits(threadId: ThreadId, received: string) {
      const expected = Buffer.from(await token(threadId), "hex");
      const supplied = Buffer.from(received, "hex");
      return supplied.length === expected.length && timingSafeEqual(supplied, expected);
    },
  };
}

type HoldRow = { id: string; kind: string; state: HeldState; actor: ThreadId; issuer: ThreadId | null; exact: string };
export function liveStanding(db: Database, journal: JournalStore, identity: PluginIdentity, dataDir: string,
  standingFor: (questId: QuestId) => Promise<NonNullable<Standing["status"]>>, now = Date.now,
) {
  const holds = db.prepare<{ threadId: ThreadId; questId: QuestId; keeper: number; now: number; limit: number }, HoldRow>(`
    SELECT id, kind, state, actor_thread_id AS actor, issued_by_thread_id AS issuer, exact_act AS exact
    FROM held_acts
    WHERE (actor_thread_id = @threadId OR (@keeper AND (quest_id = @questId OR approver = @questId)))
      AND (state IN ('waiting', 'escalated') OR (state = 'approved' AND grant_expiry > @now))
    ORDER BY (actor_thread_id = @threadId AND state = 'approved') DESC, rowid DESC
    LIMIT @limit
  `);
  const workItems = db.prepare<[QuestId, number, ThreadId], { id: string; track: string; state: string }>(`
    SELECT id, track, state FROM work_items WHERE quest_id = ? AND (? OR owner_thread_id = ?)
      AND state NOT IN ('merged', 'deployed', 'closed', 'reverted')
    ORDER BY state IN ('changes-requested', 'approved', 'deploy-failed') DESC, updated_at DESC LIMIT 3
  `);
  const workCounts = db.prepare<[QuestId, number, ThreadId], { state: string; count: number }>(`
    SELECT state, count(*) AS count FROM work_items WHERE quest_id = ? AND (? OR owner_thread_id = ?)
    GROUP BY state ORDER BY state
  `);
  return async (threadId: ThreadId): Promise<string | undefined> => {
    const owner = resolveThreadIdentity(db, threadId);
    if (!owner || owner.job === "descendant") return;
    const { questId } = owner;
    const isKeeper = owner.job === "keeper";
    const status = isKeeper && owner.state !== "fenced" ? await standingFor(questId) : undefined;
    const keeper = readSlot(db, questId)!;
    const quest = readQuest(db, questId)!;
    if (owner.state === "fenced" || (isKeeper && keeper.threadId !== threadId)) {
      if (!isKeeper) return;
      return quest.kind === "outpost" && quest.state === "closed"
        ? "This outpost has been retired." : `You no longer hold this quest. The current Keeper is ${keeper.threadId}.`;
    }
    const entries = journalOrder(journal.preview(threadId).entries);
    const at = now();
    const held = holds.all({ threadId, questId, keeper: Number(isKeeper), now: at, limit: LEDGER_PAGE_SIZE }).flatMap<Standing["held"][number]>(row => {
      const { id, kind, state, actor, issuer, exact } = row;
      if (state !== "approved") return [{ id, kind, state }];
      const dir = grantDirectory(dataDir, actor);
      if (grantUsed(dir, id) || guardFenced(dir) || (issuer && guardFenced(grantDirectory(dataDir, issuer)))) return [];
      return [{ id, kind, state, ...(actor === threadId && { invocation: replayInvocation(JSON.parse(exact) as HeldMatch) }) }];
    });
    return renderStanding({ questId, goal: quest.mandate, ledger: `${identity.toolPrefix}ledger`, grant: `${identity.toolPrefix}grant`,
      plan: readPlan(db, questId), ...readStandingAsks(db, questId, isKeeper), held,
      ...(status && { status }),
      ...(isKeeper && quest.kind === "home" && { home: homeQuestStanding(db, questId) }),
      ...(isKeeper ? {} : { worker: { brief: workerBrief(db, threadId)!, keeper: keeper.threadId } }),
      now: entries.find(({ status }) => status === "doing" || status === "blocked"),
      next: entries.find(({ status }) => status === "todo"),
      work: { counts: workCounts.all(questId, Number(isKeeper), threadId), items: workItems.all(questId, Number(isKeeper), threadId) },
      wake: nextWake(db, { questId, ownerThreadId: isKeeper ? null : threadId }),
    });
  };
}

export function standingForWorkerWake(bb: BbPluginApi, db: Database, read: ReturnType<typeof liveStanding>) {
  return async (threadId: ThreadId, signal?: AbortSignal) => {
    const worker = readWorker(db, threadId);
    if (!worker || worker.state === "released") return;
    const thread = await bb.sdk.threads.get({ threadId, signal });
    if (thread.providerId === "pi" && thread.environmentId) {
      const [environment, config] = await Promise.all([
        bb.sdk.environments.get({ environmentId: thread.environmentId, signal }),
        bb.sdk.system.config(),
      ]);
      if (environment.hostId && environment.hostId === config.primaryHostId) return;
    }
    return read(threadId);
  };
}
