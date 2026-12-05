import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { QuestId } from "../../../src/core/ids.ts";
import type { Database } from "../../../src/store/db.ts";
import { readHistory } from "../../../src/store/history.ts";
import { enqueueWake, readDelivery } from "../../../src/store/outbox.ts";
import { setGlobalPause, setQuestHold } from "../../../src/store/pause.ts";
import { createQuest, readQuest } from "../../../src/store/quests.ts";
import { replaceKeeper } from "../../../src/store/slots.ts";
import { createAsks } from "../../../src/server/asks.ts";

const questId = z.custom<QuestId>((value) => typeof value === "string" && value.startsWith("qst_"));
const threadId = z.string();
const rpc = defineRpcContract({
  "delivery.setup": { input: z.object({ threadId, workerId: threadId }), output: questId },
  "delivery.ravenEffectAsk": { input: threadId, output: z.string() },
  "delivery.enqueue": { input: z.object({ questId, id: z.string(), notBefore: z.number() }), output: z.boolean() },
  "delivery.row": { input: z.string(), output: z.json() },
  "delivery.replace": { input: z.object({ questId, threadId }), output: z.null() },
  "delivery.pause": { input: z.object({ questId: questId.optional(), held: z.boolean() }), output: z.null() },
  "delivery.send": { input: z.object({ threadId, text: z.string() }), output: z.json() },
  "delivery.history": { input: questId, output: z.json() },
  "delivery.trace": { input: z.null(), output: z.json() },
  "delivery.timeline": { input: threadId, output: z.json() },
  "delivery.reparent": { input: z.object({ threadId, parentThreadId: threadId }), output: z.json() },
});

export function registerDeliveryProbe(bb: BbPluginApi, db: Database, projectId: string) {
  async function owned(id: string) {
    const thread = await bb.sdk.threads.get({ threadId: id });
    if (thread.projectId !== projectId) throw new Error("Not a delivery probe thread");
    return thread;
  }

  function requireQuest(id: QuestId) {
    if (!readQuest(db, id)) throw new Error("Not a delivery probe quest");
  }

  const trace: Record<string, string | number | null>[] = [];
  for (const type of ["thread.active", "thread.idle", "thread.failed", "experimental_thread.parentChanged"] as const) {
    bb.events.on(type, ({ thread }) => {
      if (thread.projectId === projectId) trace.push({ type, threadId: thread.id, status: thread.status, at: Date.now() });
    });
  }
  bb.events.on("turn.failed", ({ threadId, requestId, attemptNumber }) => {
    if (db.prepare("SELECT 1 FROM workers WHERE thread_id = ?").get(threadId)) {
      trace.push({ type: "turn.failed", threadId, requestId, attemptNumber, at: Date.now() });
    }
  });
  bb.rpc.register(rpc, {
    "delivery.setup": async ({ threadId, workerId }) => {
      await owned(threadId);
      await owned(workerId);
      return db.transaction(() => {
        const quest = createQuest(db, {
          kind: "quest", shortName: "delivery", title: "Delivery", mandate: "Check host delivery",
          keeper: { name: "Wren", threadId },
        }, Date.now());
        db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES (?, ?, 'smith', 'Leaf', 'fixture', 'working')")
          .run(workerId, quest.questId);
        return quest.questId;
      }).immediate();
    },
    "delivery.ravenEffectAsk": async (threadId) => {
      await owned(threadId);
      return createAsks(db, () => {}).create(threadId, {
        question: "Open the fixture outpost?", why: "Check that a plain ask can carry an effect.", meanwhile: "Wait.",
        options: [{ label: "Open it", detail: "Start the fixture outpost." }, { label: "Decline", detail: "Leave it closed." }],
        recommendation: 1,
      }, { kind: "open-outpost", projectId, charter: "Watch the fixture repository" }).id;
    },
    "delivery.enqueue": ({ questId, id, notBefore }) => {
      requireQuest(questId);
      return enqueueWake(db, { questId, id, notBefore, kind: "answer", event: id }, Date.now());
    },
    "delivery.row": (id) => readDelivery(db, id) ?? null,
    "delivery.replace": async ({ questId, threadId }) => {
      requireQuest(questId);
      await owned(threadId);
      replaceKeeper(db, questId, 1, threadId, "delivery probe", Date.now());
      return null;
    },
    "delivery.pause": ({ questId, held }) => {
      if (questId) {
        requireQuest(questId);
        setQuestHold(db, questId, held);
      } else {
        setGlobalPause(db, held);
      }
      return null;
    },
    "delivery.send": async ({ threadId, text }) => {
      await owned(threadId);
      return bb.sdk.threads.send({ threadId, mode: "queue-if-active", input: [{ type: "text", text, mentions: [] }] });
    },
    "delivery.history": (id) => JSON.parse(JSON.stringify(readHistory(db, id, 30))),
    "delivery.trace": () => trace,
    "delivery.timeline": async (threadId) => {
      await owned(threadId);
      const { rows } = await bb.sdk.threads.timeline({ threadId });
      return { rows: rows.flatMap((row): Record<string, string | number | null>[] => {
        if (row.kind === "conversation" && row.role === "user") {
          return [{ kind: row.kind, role: row.role, text: row.text }];
        }
        if (row.kind === "system" && row.systemKind === "operation" && row.operationKind === "compaction") {
          return [{ kind: row.kind, operationKind: row.operationKind, title: row.title, status: row.status }];
        }
        return [];
      }) };
    },
    "delivery.reparent": async ({ threadId, parentThreadId }) => {
      await owned(threadId);
      await owned(parentThreadId);
      return bb.sdk.threads.update({ threadId, parentThreadId });
    },
  });
}
