import {
  defineRpcContract, type BbPluginApi, type MessageDispatchHookContext, type MessageDispatchHookDecision,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TAVERN, type PluginIdentity } from "./src/plugin-id.ts";
import { createDispatchHandler } from "./src/server/dispatch.ts";
import { observeAssistantText, observeFailures } from "./src/server/events.ts";
import { registerGuardEnv } from "./src/server/guard/env.ts";
import { runOutbox, sweepOutbox } from "./src/server/outbox.ts";
import { registerTavernTools } from "./src/server/tools/registry.ts";
import { openDatabase } from "./src/store/db.ts";

const rpc = defineRpcContract({
  status: { input: z.null(), output: z.object({ pluginId: z.string(), ready: z.literal(true) }) },
});

export function registerTavern(
  bb: BbPluginApi,
  identity: PluginIdentity,
  probe?: (context: MessageDispatchHookContext) => MessageDispatchHookDecision | undefined,
  labEnv?: Parameters<typeof registerGuardEnv>[3],
): ReturnType<typeof openDatabase> {
  if (bb.pluginId !== identity.pluginId) {
    throw new Error(`Tavern expected ${identity.pluginId}, but BB loaded ${bb.pluginId}`);
  }
  const db = openDatabase(bb.storage);
  const prepareGuard = registerGuardEnv(bb, db, identity, labEnv);
  registerTavernTools(identity, bb.agents);
  const lastAssistantText = observeAssistantText(bb, db);
  const dispatch = createDispatchHandler(
    db, lastAssistantText, Date.now, (error) => bb.log.error(`Tavern could not record dispatch provenance: ${String(error)}`),
  );
  bb.experimental_hooks.on("message.dispatch", (context) => {
    const decision = dispatch(context);
    return probe?.(context) ?? decision ?? prepareGuard(context);
  });
  const reconcileFailures = observeFailures(bb, db);
  bb.background.service("outbox", {
    start: (signal) => runOutbox(async () => {
      await reconcileFailures(signal);
      await sweepOutbox(db, (input) => bb.sdk.threads.send(input), identity, Date.now, signal);
    }, signal),
  });
  bb.rpc.register(rpc, {
    status: () => ({ pluginId: identity.pluginId, ready: true as const }),
  });
  return db;
}

export default function tavern(bb: BbPluginApi): void {
  registerTavern(bb, TAVERN);
}
