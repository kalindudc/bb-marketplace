import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ThreadId } from "../core/ids.ts";
import { guardHost } from "../host/guard-contract.ts";
import { retiredThread } from "./quests.ts";

export async function checkPlacedRelease(bb: BbPluginApi, threadId: ThreadId): Promise<boolean> {
  const thread = await bb.sdk.threads.get({ threadId }).catch(error => {
    if (!retiredThread(error)) throw error;
    return null;
  });
  if (!thread || thread.archivedAt !== null) return false;
  if (["active", "starting", "stopping"].includes(thread.runtime.displayStatus)) {
    throw new Error(`Placed worker ${threadId} is still running. Let it finish or stop its turn before release.`);
  }
  if (!thread.environmentId && thread.status === "error") return true;
  const env = thread.environmentId && await bb.sdk.environments.get({ environmentId: thread.environmentId });
  if (!env || !env.path || !env.isGitRepo || env.projectId !== thread.projectId) {
    throw new Error(`Tavern could not read the placed worker ${threadId}'s Git checkout. It has not been released.`);
  }
  const check = await bb.hosts.experimental_client({ contract: guardHost }).call("checkCheckout", { path: env.path }, { hostId: env.hostId });
  if (check.status !== "clean") {
    throw new Error(`Placed worker ${threadId} has uncommitted changes or no Git commit. Commit the work before release.`);
  }
  return true;
}
