import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { QuestId } from "../core/ids.ts";
import { STANDINGS } from "../core/standing.ts";
import type { QuestService } from "./quests.ts";
import { closeFields } from "./tools/tavern-close.ts";
import type { PauseControl } from "./guard/pause.ts";

const questId = z.custom<QuestId>((value) => typeof value === "string" && /^qst_.+$/.test(value));
const scope = z.strictObject({ questId: questId.optional() });
const questState = z.enum(["open", "closed"]);
const started = {
  quest: z.object({
    questId, kind: z.enum(["home", "quest", "outpost"]), shortName: z.string(), title: z.string(),
    mandate: z.string(), outpostId: questId.nullable(), state: questState,
  }),
  keeper: z.object({ questId, threadId: z.string(), name: z.string(), revision: z.number() }),
};

export function registerQuestRpc(bb: BbPluginApi, quests: QuestService) {
  const contract = defineRpcContract({
    "quest.start": {
      input: z.strictObject({ goal: z.string().trim().min(1), projectId: z.string().min(1).optional(), threadId: z.string().min(1).optional() }),
      output: z.object(started),
    },
    "quest.close": { input: z.strictObject({ questId, ...closeFields }), output: z.object({ questId, state: questState }) },
    "quest.status": { input: scope, output: z.array(z.object({
      ...started, state: z.enum(STANDINGS), closed: z.boolean(), paused: z.boolean(), openAsks: z.number(),
      keeperFailed: z.boolean(), keeperActive: z.boolean(), openSteps: z.boolean(), blockedSteps: z.number(),
      lastActivityAt: z.number(), quiet: z.boolean(),
    })) },
  });
  const clientOnly = (kind: string) => {
    if (kind !== "client") {
      throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Use the Tavern client to start or close a quest." });
    }
  };
  bb.rpc.register(contract, {
    "quest.start": (input, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return quests.start(input);
    },
    "quest.close": ({ questId, ...claims }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return quests.close(questId, claims);
    },
    "quest.status": ({ questId }) => quests.status(questId),
  });
}
const hold = z.object({ since: z.number().nullable() }).nullable();
const state = z.object({
  global: hold, quest: hold, stopping: z.array(z.string()), heldThreads: z.number(),
  label: z.string(), detail: z.string(),
});
export const pauseRpc = defineRpcContract({
  "pause.status": { input: scope, output: state },
  "pause.pause": { input: scope, output: state },
  "pause.resume": { input: scope, output: state },
});

export function registerPauseRpc(bb: BbPluginApi, pause: PauseControl) {
  bb.rpc.register(pauseRpc, {
    "pause.status": ({ questId }) => pause.status(questId),
    "pause.pause": ({ questId }) => pause.pause(questId),
    "pause.resume": ({ questId }, { experimental_caller }) => {
      if (experimental_caller.kind !== "client") {
        throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Only you can resume work in Tavern." });
      }
      return pause.resume(questId);
    },
  });
}
