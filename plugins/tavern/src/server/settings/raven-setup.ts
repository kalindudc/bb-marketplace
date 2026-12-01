import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { ravenHomeInstructions, ravenSettingsReadOnly, ravenSettingsReadOnlyMessage } from "../../shared/raven";
import type { TavernSettings } from "../../shared/settings";
import type { KeeperStore } from "../keeper/store";

export function assertRavenSettingsWriter(store: KeeperStore, threadId?: string | null) {
  if (threadId && ravenSettingsReadOnly(store.get("members", threadId)?.classId)) throw new PluginCliError(ravenSettingsReadOnlyMessage);
}

export async function ravenSetupActor(bb: BbPluginApi, threadId: string, signal?: AbortSignal) {
  const thread = await bb.sdk.threads.get({ threadId, signal });
  return thread.title?.trim() || threadId;
}

export function ravenSetupInstructions(ravens: TavernSettings["ravens"]) {
  return ravens.home ? {} : { homeKeeperInstructions: ravenHomeInstructions };
}
