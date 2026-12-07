import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { guardHost } from "../host/guard-contract.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;

export async function placedCheckoutIssue(bb: BbPluginApi, thread: Thread, name: string, signal?: AbortSignal): Promise<string | null> {
  if (!thread.environmentId && thread.status === "error") return null;
  const unavailable = `Tavern could not check ${name}’s Git checkout. The worker was kept. Check the checkout before release.`;
  try {
    const env = thread.environmentId && await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
    if (!env || !env.path || !env.isGitRepo || env.projectId !== thread.projectId) return unavailable;
    const check = await bb.hosts.experimental_client({ contract: guardHost }).call("checkCheckout", { path: env.path }, { hostId: env.hostId, signal });
    if (check.status === "clean") return null;
    return `${name} has uncommitted changes or no Git commit. The worker was kept. Commit the work before release.`;
  } catch (error) {
    signal?.throwIfAborted();
    bb.log.warn(`Tavern could not check a placed worker's checkout (${(error as Error)?.name ?? "error"}).`);
    return unavailable;
  }
}
