import {
  defineRpcContract, type BbPluginApi, type MessageDispatchHookContext, type MessageDispatchHookDecision,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TAVERN, type PluginIdentity } from "./src/plugin-id.ts";
import { registerPauseCli } from "./src/server/cli.ts";
import { createDispatchHandler } from "./src/server/dispatch.ts";
import { observeAssistantText, observeFailures } from "./src/server/events.ts";
import { registerGuardEnv } from "./src/server/guard/env.ts";
import { createPauseControl } from "./src/server/guard/pause.ts";
import { runOutbox, sweepOutbox } from "./src/server/outbox.ts";
import { registerPauseRpc } from "./src/server/rpc.ts";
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
  const pause = createPauseControl(bb, db);
  registerPauseCli(bb, identity, pause);
  registerPauseRpc(bb, pause);
  registerTavernTools(identity, bb.agents);
  const lastAssistantText = observeAssistantText(bb, db);
  const dispatch = createDispatchHandler(
    db, lastAssistantText, Date.now, (error) => bb.log.error(`Tavern could not record dispatch provenance: ${String(error)}`), pause,
  );
  bb.experimental_hooks.on("message.dispatch", async (context) => {
    const decision = dispatch(context);
    if (decision.action === "wait") {
      await pause.typedResume(context);
      const stillHeld = pause.wait(context);
      if (stillHeld) return stillHeld;
    } else if (decision.action === "reject") {
      return decision;
    }
    const proof = probe?.(context);
    if (proof) return proof;
    const guard = await prepareGuard(context);
    return pause.wait(context) ?? guard ?? { action: "proceed" };
  });
  const reconcileFailures = observeFailures(bb, db);
  bb.background.service("outbox", {
    start: (signal) => runOutbox(async () => {
      await pause.sweep(signal);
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
