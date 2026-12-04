import type { BbPluginApi, ExperimentalPluginProviderEnvContext, ExperimentalPluginProviderEnvEntry, MessageDispatchHookContext, MessageDispatchHookDecision } from "@get-bb/plugin-sdk";
import { join } from "node:path";
import type { PluginIdentity } from "../../plugin-id.ts";
import { grantDirectory } from "../../guard/grants-file.ts";
import { guardHost } from "../../host/guard-contract.ts";
import type { Database } from "../../store/db.ts";
import { resolveThreadIdentity } from "../identity.ts";

type LabEnv = (context: ExperimentalPluginProviderEnvContext) => ExperimentalPluginProviderEnvEntry[] | undefined;

export function registerGuardEnv(bb: BbPluginApi, db: Database, identity: PluginIdentity, labEnv?: LabEnv) {
  const owns = (threadId: string, extra: ExperimentalPluginProviderEnvEntry[] | undefined) =>
    extra !== undefined || resolveThreadIdentity(db, threadId) !== undefined;
  const primaryHost = async () => (await bb.sdk.system.config()).primaryHostId;
  bb.providers.experimental_contributeEnv("pi", async (context) => {
    const { threadId, hostId } = context;
    if (!threadId) return [];
    const extra = labEnv?.(context);
    if (!owns(threadId, extra) || hostId !== await primaryHost()) return [];
    const dataDir = join(bb.server.experimental_dataDir, "plugins", identity.pluginId);
    await install(hostId);
    return [{ name: identity.guardVariable, value: grantDirectory(dataDir, threadId), reason: "Tavern local Pi hold" }, ...(extra ?? [])];
  });

  async function install(hostId: string) {
    const client = bb.hosts.experimental_client({ contract: guardHost });
    await client.call("installGuard", identity.pluginId, { hostId, timeoutMs: 3_000 });
  }

  return async ({ host, environmentIntent, project, requestedExecution, thread, attempt }: MessageDispatchHookContext):
    Promise<MessageDispatchHookDecision | undefined> => {
    if (requestedExecution.providerId !== "pi" || attempt !== "start-turn") return;
    if (environmentIntent?.kind === "provider" && environmentIntent.machine.type === "new") return;
    // Every thread on the server passes through here; never wait on the host for one Tavern doesn't manage.
    if (labEnv === undefined && resolveThreadIdentity(db, thread.id) === undefined) return;
    const primary = await primaryHost();
    const hostId = host?.id ?? (environmentIntent?.kind === "provider" && environmentIntent.machine.type === "existing"
      ? environmentIntent.machine.hostId : primary);
    if (!hostId || hostId !== primary || !owns(thread.id, labEnv?.({ hostId, projectId: project.id, threadId: thread.id }))) return;
    try {
      await install(hostId);
    } catch (error) {
      bb.log.error(`Tavern could not install the local Pi guard: ${String(error)}`);
      return { action: "reject", message: "Tavern could not install the Pi guard. Ask your Keeper to repair it before retrying." };
    }
  };
}
