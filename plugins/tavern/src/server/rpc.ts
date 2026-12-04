import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { QuestId } from "../core/ids.ts";
import type { PauseControl } from "./guard/pause.ts";

const scope = z.object({
  questId: z.custom<QuestId>((value) => typeof value === "string" && /^qst_.+$/.test(value)).optional(),
}).strict();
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
