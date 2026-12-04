import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TAVERN, type PluginIdentity } from "./src/plugin-id.ts";
import { registerTavernTools } from "./src/server/tools/registry.ts";
import { openDatabase } from "./src/store/db.ts";

const rpc = defineRpcContract({
  status: { input: z.null(), output: z.object({ pluginId: z.string(), ready: z.literal(true) }) },
});

export function registerTavern(bb: BbPluginApi, identity: PluginIdentity): void {
  if (bb.pluginId !== identity.pluginId) {
    throw new Error(`Tavern expected ${identity.pluginId}, but BB loaded ${bb.pluginId}`);
  }
  openDatabase(bb.storage);
  registerTavernTools(identity, bb.agents);
  bb.rpc.register(rpc, {
    status: () => ({ pluginId: identity.pluginId, ready: true as const }),
  });
}

export default function tavern(bb: BbPluginApi): void {
  registerTavern(bb, TAVERN);
}
