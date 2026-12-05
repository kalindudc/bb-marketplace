import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import { z } from "zod";
import { askDraft, askQuestions } from "../core/ask.ts";
import type { Asks } from "./asks.ts";
import { directive } from "./tools/tavern-ask.ts";
import { homedir } from "node:os";
import { cliCommand, PLUGIN_CLI_OUTPUT_MAX_BYTES, PluginCliError,
  type BbPluginApi, type MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import { forgeAdapters, type RunForge } from "../core/forges.ts";
import { SETUP_TAG, setupStatusSchema } from "../core/setup-rpc.ts";
import type { Settings } from "../core/settings.ts";
import type { Database } from "../store/db.ts";
import { readGlobalPause } from "../store/pause.ts";
import { beginSetup, dismissSetup, latestSetupThread, setupStatus } from "../store/setup.ts";

const prompt = "Set up Tavern for me for the first time. Use the tavern-setup skill you were given. Show me the settings preview, and apply it only after I approve.";
export function createSetup(bb: BbPluginApi, db: Database, settings: () => Readonly<Settings>, now = Date.now) {
  let inFlight: Promise<{ threadId: string }> | undefined;
  let pending: { token: string; projectId: string; threadId?: string } | undefined;
  const changed = () => bb.rpc.experimental_invalidate([SETUP_TAG]);

  async function launch() {
    const recent = latestSetupThread(db);
    if (recent) {
      const get = bb.sdk.threads.get({ threadId: recent.threadId });
      const thread = await get.catch(error => {
        if (error instanceof Error && (("status" in error && [404, 410].includes(Number(error.status))) ||
            ("code" in error && error.code === "thread_not_found"))) return null;
        throw error;
      });
      if (thread && thread.archivedAt === null && thread.deletedAt === null &&
          (now() - recent.startedAt < settings().setupReuseMinutes * 60_000 || ["pending", "active"].includes(thread.status) ||
           ["starting", "stopping"].includes(thread.runtime.displayStatus))) return { threadId: thread.id };
    }
    if (readGlobalPause(db)) throw new Error("Resume Tavern before starting setup.");
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    const personal = projects.find(project => project.kind === "personal");
    if (!personal) throw new Error("BB has no Personal project for the setup thread.");
    const start = { token: randomUUID(), projectId: personal.id, threadId: undefined as string | undefined };
    pending = start;
    try {
      const thread = await bb.sdk.threads.spawn({
        projectId: start.projectId, providerId: "pi", visibility: "visible", environment: { type: "project-default" },
        title: "Tavern setup", prompt, pluginMetadata: {},
        pluginSubmission: { pluginId: bb.pluginId, data: start.token },
      });
      if (start.threadId !== thread.id) throw new Error("BB did not bind the setup thread before its first turn.");
      return { threadId: thread.id };
    } finally { pending = undefined; }
  }

  return {
    start: () => inFlight ??= launch().finally(() => { inFlight = undefined; }),
    status: () => setupStatusSchema.parse(setupStatus(db)),
    notNow: () => {
      const status = dismissSetup(db, now());
      changed();
      return status;
    },
    changed,
    bind({ thread, attempt, requestedExecution, experimental_submission: submission }: MessageDispatchHookContext) {
      if (!pending || submission?.pluginId !== bb.pluginId || submission.data !== pending.token) return false;
      if (attempt !== "start-turn" || thread.status !== "pending" || thread.parentThreadId !== null ||
          thread.originPluginId !== bb.pluginId || thread.projectId !== pending.projectId ||
          thread.providerId !== "pi" || requestedExecution.providerId !== "pi" || (pending.threadId && pending.threadId !== thread.id)) {
        throw new Error("Tavern could not bind this setup thread.");
      }
      if (!pending.threadId) {
        beginSetup(db, thread.id, now());
        pending.threadId = thread.id;
        changed();
      }
      return true;
    },
  };
}

export type Setup = ReturnType<typeof createSetup>;

function remoteHost(remote: string): string | undefined {
  const host = /^[^:/@]+@([\w.-]+):[^/]/.exec(remote)?.[1] ??
    URL.parse(remote)?.host;
  return host || undefined;
}

export async function discoverSetup(bb: BbPluginApi, settings: Readonly<Settings>,
  { project, host, signal }: { project?: string; host?: string; signal?: AbortSignal }, run?: RunForge) {
  const [projects, config] = await Promise.all([bb.sdk.projects.list({ includePersonal: true, signal }), bb.sdk.system.config()]);
  const hostId = host ?? config.primaryHostId;
  if (project && !projects.some(row => row.id === project)) throw new PluginCliError("Choose an existing project for discovery.");
  const projectId = project ?? projects.find(row => row.kind === "personal")?.id ?? projects[0]?.id;
  const projectRouting = projectId ? { projectId } : {};
  const routed = hostId && projectId ? { hostId, projectId } : projectRouting;
  const [offered, unrouted, machines, pi, sources] = await Promise.all([
    bb.sdk.environments.listProviders({ ...routed, signal }),
    hostId && projectId ? bb.sdk.environments.listProviders({ ...projectRouting, signal }) : [],
    bb.sdk.hosts.experimental_listProviders(),
    bb.sdk.providers.models({ ...(hostId ? { hostId } : { projectId: project }), signal, providerId: "pi" }).then(catalog => ({
      models: catalog.models.map(({ id, model, displayName, isDefault, supportedReasoningEfforts }) =>
        ({ id, model, displayName, isDefault, reasoning: supportedReasoningEfforts.map(level => level.reasoningEffort) })),
      error: catalog.modelLoadError?.code ?? null,
    }), () => ({ models: [], error: "The Pi model catalog is unavailable." })),
    Promise.all(projects.filter(row => !project || row.id === project).map(async row => ({
      id: row.id, name: row.name, kind: row.kind,
      remotes: row.gitRemoteUrl ? [remoteHost(row.gitRemoteUrl)].filter(Boolean) : [],
      repos: await Promise.all(row.sources.map(async ({ path, hostId, isDefault }) => {
        const source = { path, hostId, isDefault, defaultBranch: null };
        try {
          const matches = await bb.sdk.environments.list({ projectId: row.id, path, hostId, signal });
          const branches = [...new Set(matches.filter(env => env.path === path && env.hostId === hostId && env.projectId === row.id)
            .flatMap(env => env.defaultBranch ? [env.defaultBranch] : []))];
          return branches.length === 1 ? { ...source, defaultBranch: branches[0] } : source;
        } catch { return { ...source, error: "BB could not read this source." }; }
      })),
    }))),
  ]);
  signal?.throwIfAborted();
  const environments = [...offered, ...unrouted.filter(provider => provider.machineProviderId && !offered.some(row => row.id === provider.id))];
  const read: RunForge = run ?? ((program, cwd, args) => {
    try {
      return execFileSync(program, args, { cwd, timeout: settings.prLookupTimeoutMs,
        maxBuffer: settings.ravenOutputBytes, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" } }).trim();
    } catch { return undefined; }
  });
  const forges = forgeAdapters(settings.forgeProfiles).filter(adapter => adapter.enabled && !adapter.invalid)
    .map(adapter => ({ id: adapter.id, kind: adapter.kind, program: adapter.program,
      ...(adapter.kind === "command" || host !== undefined && host !== config.primaryHostId
        ? { installed: "not-probed" as const, hosts: [] } : adapter.probe(read, homedir())) }));
  const claimed = new Set(forges.flatMap(adapter => adapter.hosts.map(row => row.host)));
  return { hostId, projects: sources, environments, machines, pi, forges,
    unclaimed: [...new Set(sources.flatMap(row => row.remotes.filter((value): value is string => !!value)))]
      .filter(value => !claimed.has(value)) };
}

export function setupCommands(bb: BbPluginApi, setup: Setup, settings: () => Readonly<Settings>, asks: Asks) {
  return {
    "setup status": cliCommand({
      summary: "Show the first-run setup state",
      run: () => ({ exitCode: 0, stdout: JSON.stringify(setup.status()) }),
    }),
    "setup start": cliCommand({
      summary: "Open the first-run setup interview (user only)",
      async run(_input, { threadId }) {
        if (threadId) throw new PluginCliError("Only you can start Tavern setup. Run this outside an agent thread.", { code: "forbidden" });
        const result = await setup.start();
        return { exitCode: 0, stdout: JSON.stringify(result) };
      },
    }),
    "setup ask": cliCommand({
      summary: "Open a decision card in the current setup interview",
      options: { file: { type: "string", required: true, description: "Absolute path to a JSON draft or questions list" } },
      async run({ options: { file } }, { threadId, signal }) {
        if (!threadId || !asks.canSetupAsk(threadId)) throw new PluginCliError("Only the current setup interview can open this card.", { code: "forbidden" });
        if (!posix.isAbsolute(file) && !win32.isAbsolute(file)) throw new PluginCliError("Use an absolute file path on the setup host.");
        const thread = await bb.sdk.threads.get({ threadId, signal });
        const environment = thread.environmentId && await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
        const hostId = (environment ? environment.hostId : undefined) ?? (await bb.sdk.system.config()).primaryHostId;
        if (!hostId) throw new PluginCliError("Could not find the setup thread's host.");
        const row = await bb.sdk.files.read({ hostId, path: file, signal });
        let raw: unknown;
        try { raw = JSON.parse(row.contentEncoding === "base64" ? Buffer.from(row.content, "base64").toString("utf8") : row.content); }
        catch { throw new PluginCliError("The setup draft is not valid JSON."); }
        try {
          const parsed = z.union([askDraft, z.strictObject({ questions: askQuestions })]).parse(raw);
          signal?.throwIfAborted();
          return { exitCode: 0, stdout: directive(asks.createSetup(threadId, parsed)) };
        } catch (error) {
          throw new PluginCliError(error instanceof Error ? error.message : "Could not open the setup question.");
        }
      },
    }),
    "setup discover": cliCommand({
      summary: "Read projects, providers, Pi models and available forge adapters",
      options: { project: { type: "string", description: "Limit discovery to one project ID" },
        host: { type: "string", description: "Read provider catalogs for this host" } },
      async run({ options }, { signal }) {
        const result = await discoverSetup(bb, settings(), { ...options, signal });
        const stdout = JSON.stringify(result);
        if (Buffer.byteLength(stdout) > PLUGIN_CLI_OUTPUT_MAX_BYTES)
          throw new PluginCliError("Discovery is too large. Use --project to narrow the project list.");
        return { exitCode: 0, stdout };
      },
    }),
  };
}
