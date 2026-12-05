import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomBytes } from "node:crypto";
import { finishProbeTick } from "../store/wakes.ts";
import { probeInterval, probeTick, type createProbes } from "./probes.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import type { Settings } from "../core/settings.ts";
import { requireBytes } from "./limit-settings.ts";
import { parseWake, type WakeInput } from "../core/wake.ts";
import type { Database } from "../store/db.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readQuest } from "../store/quests.ts";
import { readKeeperHandoff, readSlot } from "../store/slots.ts";
import { readSpendHold } from "../store/spend.ts";
import { cancelOwnedWake, cancelWakes, dueWakes, enqueueScheduledWake, expireTicks, insertWake, listWakes } from "../store/wakes.ts";
import { resolveThreadIdentity } from "./identity.ts";

type Ready = (threadId: ThreadId, signal?: AbortSignal) => Promise<boolean>;

export function threadReadyForTick(bb: BbPluginApi): Ready {
  return async (threadId, signal) => {
    try {
      const thread = await bb.sdk.threads.get({ threadId, signal });
      return thread.status === "idle" && thread.runtime.displayStatus === "idle" &&
        thread.archivedAt === null && thread.deletedAt === null &&
        (await bb.sdk.threads.queuedMessages.list({ threadId, signal })).length === 0;
    } catch (error) {
      if (!signal?.aborted && !(error instanceof Error && "status" in error && (error.status === 404 || error.status === 410))) {
        bb.log.warn(`Tavern could not check whether ${threadId} is ready for a tick.`);
      }
      return false;
    }
  };
}

export function memberFailed(db: Database, threadId: ThreadId) {
  return db.prepare("SELECT 1 FROM thread_failures WHERE thread_id = ? AND final = 1").get(threadId) !== undefined;
}

export function roundInterval(minutes: number, config: Readonly<Settings>) {
  if (!Number.isSafeInteger(minutes * 60_000) || !Number.isSafeInteger(minutes) || minutes < config.shortestTickMinutes) {
    throw new Error("Use whole minutes at or above Shortest tick (minutes).");
  }
  return minutes * 60_000;
}

export function scheduleRound(db: Database, questId: QuestId, threadId: ThreadId, by: ThreadId,
  minutes: number, config: Readonly<Settings>, at: number) {
  const intervalMs = roundInterval(minutes, config);
  return insertWake(db, { questId, ownerThreadId: threadId }, `round:${threadId}`, {
    kind: "tick", intervalMs, nextAt: at + intervalMs, remaining: null, deadline: null,
    condition: null, note: "Standing round. Report only a finding; otherwise end the turn.",
  }, by, at, config);
}

export function createWakes(db: Database, settings: () => Settings, ready: Ready, now = Date.now,
  probes?: Pick<ReturnType<typeof createProbes>, "run" | "stopHeld">, warn?: (message: string) => void) {
  const running = new Set<string>();
  function member(threadId: ThreadId) {
    const owner = resolveThreadIdentity(db, threadId);
    if (!owner || owner.job === "descendant" || owner.state === "fenced" ||
        readQuest(db, owner.questId)?.state !== "open" || memberFailed(db, threadId)) {
      throw new Error("Only a current Tavern member of an open quest can manage its wakes.");
    }
    return { questId: owner.questId, ownerThreadId: owner.job === "keeper" ? null : threadId };
  }

  function page(questId?: QuestId, offset = 0) {
    return listWakes(db, { questId }, offset, LEDGER_PAGE_SIZE);
  }

  return {
    schedule(threadId: ThreadId, input: WakeInput) {
      const owner = member(threadId);
      const config = settings();
      const at = now();
      return insertWake(db, owner, randomBytes(6).toString("hex"), parseWake(input, at, config), threadId, at, config);
    },
    list(threadId: ThreadId, offset = 0) {
      const result = listWakes(db, { ...member(threadId), memberOnly: true }, offset, LEDGER_PAGE_SIZE);
      requireBytes("Wakes page", JSON.stringify(result), settings().ledgerPageBytes);
      return result;
    },
    cancel(threadId: ThreadId, id: string) {
      if (!cancelOwnedWake(db, member(threadId), id, now())) throw new Error("Choose one of your own pending wakes.");
    },
    page,
    cancelForUser(id: string) {
      if (!cancelWakes(db, { id }, "cancelled by user", now())) throw new Error("Choose a pending wake.");
    },
    async sweep(signal?: AbortSignal) {
      const held = (id: QuestId) => deliveryHeld(db, id) || !!readSpendHold(db, id);
      const at = now();
      expireTicks(db, at);
      probes?.stopHeld();
      for (const row of dueWakes(db, at)) {
        if (signal?.aborted) return;
        const { questId, ownerThreadId } = row;
        if (row.id.startsWith(probeTick)) {
          if (probes && !running.has(row.id) && !held(questId) && readQuest(db, questId)?.state === "open") {
            running.add(row.id);
            // A slow executable must not delay worker ticks, outbox delivery or the next pause sweep.
            void probes.run(questId, signal).then(() => {
              if (!signal?.aborted && !held(questId)) finishProbeTick(db, row.id, now(), probeInterval(settings()));
            }).catch(() => warn?.("Tavern could not record an outpost probe tick.")).finally(() => running.delete(row.id));
          }
          continue;
        }
        const target = () => ownerThreadId ?? readSlot(db, questId)?.threadId;
        const threadId = target();
        if (!threadId || readQuest(db, questId)?.state !== "open" || held(questId) ||
            readKeeperHandoff(db, threadId) || memberFailed(db, threadId)) continue;
        if (row.kind === "tick" && !await ready(threadId, signal)) continue;
        if (signal?.aborted || threadId !== target() || held(questId) ||
            readQuest(db, questId)?.state !== "open" || memberFailed(db, threadId) ||
            (row.kind === "tick" && row.deadline !== null && now() > row.deadline)) continue;
        enqueueScheduledWake(db, row.id, now());
      }
    },
  };
}

export type Wakes = ReturnType<typeof createWakes>;
