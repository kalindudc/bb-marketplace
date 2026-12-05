import type { BbPluginApi, ExperimentalPluginProviderEnvContext, ExperimentalPluginProviderEnvEntry, MessageDispatchHookContext, MessageDispatchHookDecision } from "@get-bb/plugin-sdk";
import { join } from "node:path";
import type { PluginIdentity } from "../../plugin-id.ts";
import { fenceGuard, grantDirectory } from "../../guard/grants-file.ts";
import { guardLimits } from "../../guard/limits.ts";
import { guardHost } from "../../host/guard-contract.ts";
import type { Database } from "../../store/db.ts";
import { createThreadAncestry, resolveThreadIdentity } from "../identity.ts";

type LabEnv = (context: ExperimentalPluginProviderEnvContext) => ExperimentalPluginProviderEnvEntry[] | undefined;

export function registerGuardEnv(
  bb: BbPluginApi, db: Database, identity: PluginIdentity, labEnv?: LabEnv, settings = () => guardLimits,
  resolveAncestry?: ReturnType<typeof createThreadAncestry>["resolve"],
  standingToken?: (threadId: string) => Promise<string>,
) {
  const installed = new Map<string, Promise<void>>();
  bb.events.on("experimental_host.deleted", ({ host }) => { installed.delete(host.id); });
  const primaryHost = async () => (await bb.sdk.system.config()).primaryHostId;
  bb.providers.experimental_contributeEnv("pi", async (context) => {
    const { threadId, hostId } = context;
    if (!threadId) return [];
    const extra = labEnv?.(context);
    let owner = resolveThreadIdentity(db, threadId);
    if (!owner && !extra) {
      const resolve = resolveAncestry ??= createThreadAncestry(bb, db).resolve;
      owner = await resolve(threadId);
    }
    if ((!owner && !extra) || hostId !== await primaryHost()) return [];
    const dataDir = join(bb.server.experimental_dataDir, "plugins", identity.pluginId);
    const dir = grantDirectory(dataDir, threadId);
    if (owner?.state === "fenced") fenceGuard(dir);
    await install(hostId);
    const variable = identity.guardVariable;
    const entry = (name: string, value: string) => ({ name, value, reason: "Tavern local Pi hold" });
    const entries = [entry(variable, dir), ...(extra ?? [])];
    if (owner?.questId) entries.push(entry(`${variable}_QUEST`, owner.questId));
    if (owner && owner.job !== "descendant" && standingToken) {
      try {
        entries.push({ name: `${variable}_STANDING`, value: await standingToken(threadId), reason: "Tavern live standing" });
      } catch {
        bb.log.warn("Tavern could not prepare live standing. The Pi guard remains active.");
      }
    }
    const limits = settings();
    if (limits.callReceiptBytes !== guardLimits.callReceiptBytes) entries.push(entry(`${variable}_RECEIPT_BYTES`, String(limits.callReceiptBytes)));
    if (limits.prLookupTimeoutMs !== guardLimits.prLookupTimeoutMs) entries.push(entry(`${variable}_PR_TIMEOUT_MS`, String(limits.prLookupTimeoutMs)));
    return entries;
  });

  function install(hostId: string): Promise<void> {
    const previous = installed.get(hostId);
    if (previous) return previous;
    const pending = Promise.resolve().then(async () => {
      const client = bb.hosts.experimental_client({ contract: guardHost });
      await client.call("installGuard", identity.pluginId, { hostId, timeoutMs: 3_000 });
    }).catch((error) => {
      if (installed.get(hostId) === pending) installed.delete(hostId);
      throw error;
    });
    installed.set(hostId, pending);
    return pending;
  }

  return async ({ host, environmentIntent, project, requestedExecution, thread, attempt }: MessageDispatchHookContext):
    Promise<MessageDispatchHookDecision | undefined> => {
    if (requestedExecution.providerId !== "pi" || attempt !== "start-turn") return;
    if (environmentIntent?.kind === "provider" && environmentIntent.machine.type === "new") return;
    // Every thread on the server passes through here; never wait on the host for one Tavern doesn't manage.
    const owner = resolveThreadIdentity(db, thread.id);
    if (labEnv === undefined && !owner) return;
    const primary = await primaryHost();
    const hostId = host?.id ?? (environmentIntent?.kind === "provider" && environmentIntent.machine.type === "existing"
      ? environmentIntent.machine.hostId : primary);
    if (!hostId || hostId !== primary || (!owner && !labEnv?.({ hostId, projectId: project.id, threadId: thread.id }))) return;
    try {
      await install(hostId);
    } catch (error) {
      bb.log.error(`Tavern could not install the local Pi guard: ${String(error)}`);
      return { action: "reject", message: "Tavern could not install the Pi guard. Ask your Keeper to repair it before retrying." };
    }
  };
}
