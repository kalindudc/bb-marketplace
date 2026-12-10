import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import { z } from "zod";
import { askDraft, askQuestions } from "../core/ask.ts";
import type { Asks } from "./asks.ts";
import { directive } from "./tools/tavern-ask.ts";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { cliCommand, PLUGIN_CLI_OUTPUT_MAX_BYTES, PluginCliError,
  type BbPluginApi, type MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import { forgeAdapters } from "../core/forges.ts";
import { normalizeGitRemote, remoteUrl } from "../core/git-remote.ts";
import { matchesPlacementTarget } from "../core/placement.ts";
import { clusterContextKind } from "../core/matcher.ts";
import { changedPin, programKeys, type reviewPrograms } from "./settings/programs.ts";
import { SETUP_TAG, setupChecks, setupStatusSchema } from "../core/setup-rpc.ts";
import { plainWords } from "../core/plain-words.ts";
import { withinBytes } from "../core/text.ts";
import type { Settings } from "../core/settings.ts";
import type { Database } from "../store/db.ts";
import { readGlobalPause } from "../store/pause.ts";
import { beginSetup, dismissSetup, finishSetup, latestSetupThread, setupStatus } from "../store/setup.ts";

const prompt = "Set up Tavern for me for the first time. Use the tavern-setup skill you were given. Show me the settings preview, and apply it only after I approve.";
export function createSetup(bb: BbPluginApi, db: Database, settings: () => Readonly<Settings>, now = Date.now) {
  let inFlight: Promise<{ threadId: string }> | undefined;
  let pending: { token: string; projectId: string; threadId?: string } | undefined;
  const changed = () => bb.rpc.experimental_invalidate([SETUP_TAG]);

  async function launch() {
    const recent = latestSetupThread(db);
    const rerun = setupStatus(db).state === "done";
    if (recent && !rerun) {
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
        title: "Tavern setup", prompt: rerun
          ? "Review my current Tavern setup. Use the tavern-setup skill you were given. Start with the Keep your current setup? card."
          : prompt, pluginMetadata: {},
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
    finish(threadId: string | undefined, checks: Record<"settings" | "forges" | "placement", string>) {
      const summary = (value: string) => withinBytes(plainWords(value), settings().askTextBytes);
      const result = setupChecks.safeParse({
        settings: summary(checks.settings), forges: summary(checks.forges), placement: summary(checks.placement),
      });
      if (!result.success) throw new PluginCliError("Summarize the result of each read-back check in plain words.");
      if (!threadId || !finishSetup(db, threadId, result.data, now())) {
        throw new PluginCliError("Finish from the current setup thread after its cards are decided.");
      }
      changed();
      return setupStatus(db);
    },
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

function profileHost(value: string) {
  return remoteUrl(value.includes("://") ? value : `https://${value}`)?.host;
}

const executableDirectories = () => (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
type CheckProgram = (path: string) => "missing" | "not-executable" | "executable";
function checkProgram(program: string): ReturnType<CheckProgram> {
  const candidates = isAbsolute(program) ? [program]
    : executableDirectories().flatMap(dir =>
      process.platform === "win32" ? [program, ...(process.env.PATHEXT ?? "").split(";").filter(Boolean).map(ext => program + ext)].map(file => join(dir, file))
        : [join(dir, program)]);
  let found = false;
  for (const file of candidates) {
    try {
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      found = true;
      accessSync(file, constants.X_OK);
      return "executable";
    } catch { /* A later PATH entry may be executable. */ }
  }
  return found ? "not-executable" : "missing";
}

type DiscoveryOptions = { project?: string; host?: string; signal?: AbortSignal };
type DiscoveryChecks = {
  run?: (program: string, cwd: string, args: readonly string[]) => Promise<string | undefined> | string | undefined;
  executable?: CheckProgram;
  review?: ReturnType<typeof reviewPrograms>;
};

function localRead(settings: Readonly<Settings>, signal?: AbortSignal): NonNullable<DiscoveryChecks["run"]> {
  const env = { ...process.env, PATH: executableDirectories().join(delimiter), LC_ALL: "C", NO_COLOR: "1", CLICOLOR_FORCE: "0", GH_FORCE_TTY: "", GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", GH_DEBUG: "", GLAB_DEBUG: "" };
  if (!env.PATH) return () => undefined;
  return (program, cwd, args) => new Promise(resolve => {
    execFile(program, args, { cwd, env, signal, timeout: settings.prLookupTimeoutMs, maxBuffer: PLUGIN_CLI_OUTPUT_MAX_BYTES,
      encoding: "utf8", windowsHide: true }, (error, stdout, stderr) => {
      // Forge status can report partial results on stderr, even on a nonzero exit. Only parse host/state lines below.
      if (["gh", "glab"].includes(program)) resolve(typeof error?.code === "string" ? undefined : `${stdout}\n${stderr}`);
      else resolve(error ? undefined : stdout);
    });
  });
}

function authHosts(status = "") {
  const hosts = new Map<string, boolean>();
  let host: string | undefined;
  for (const line of status.split(/\r?\n/)) {
    const header = /^(?:https?:\/\/)?([\w-]+(?:\.[\w-]+)+(?::\d+)?)\s*$/.exec(line);
    if (header) host = header[1].toLowerCase();
    if (host && /^\s*(?:✓|✔|X|✗|•|-)?\s*(?:Logged in to|Failed to log in to)\s/i.test(line)) {
      hosts.set(host, hosts.get(host) === true || /\bLogged in to\b/i.test(line));
    }
  }
  return hosts;
}

export async function discoverSetup(bb: BbPluginApi, settings: Readonly<Settings>,
  { project, host, signal }: DiscoveryOptions, { run = localRead(settings, signal), executable = checkProgram, review }: DiscoveryChecks = {}) {
  const [projects, config] = await Promise.all([bb.sdk.projects.list({ includePersonal: true, signal }), bb.sdk.system.config()]);
  const hostId = host ?? config.primaryHostId;
  const local = hostId === config.primaryHostId;
  if (project && !projects.some(row => row.id === project)) throw new PluginCliError("Choose an existing project for discovery.");
  const projectId = project ?? projects.find(row => row.kind === "personal")?.id ?? projects[0]?.id;
  const projectsInScope = projects.filter(row => !project || row.id === project).map(row => ({
    ...row, repository: row.gitRemoteUrl ? normalizeGitRemote(row.gitRemoteUrl) : undefined,
  }));
  const placementRules = settings.placementRules.map(rule => ({
    rule, projects: projectsInScope.filter(row => matchesPlacementTarget(rule, row.id, row.repository)).map(row => row.id),
  })).filter(row => !project || row.projects.length > 0);
  const placementProjects = new Set(placementRules.flatMap(row => row.projects));
  const shared = new Map<string, string[]>();
  for (const { id, repository } of projectsInScope) if (repository) {
    const ids = shared.get(repository);
    if (ids) ids.push(id);
    else shared.set(repository, [id]);
  }
  const sharedRepositories = [...shared].filter(([, ids]) => ids.length > 1).map(([repo, projects]) => ({ repo, projects }));
  if (projectId) placementProjects.add(projectId);
  const routed = hostId && projectId ? { hostId, projectId } : {};
  const [offered, unrouted, machines, pi, sources, contexts, reviewed] = await Promise.all([
    bb.sdk.environments.listProviders({ ...routed, signal }),
    Promise.all([...placementProjects].map(projectId => bb.sdk.environments.listProviders({ projectId, signal }))),
    bb.sdk.hosts.experimental_listProviders(),
    bb.sdk.providers.models({ ...(hostId ? { hostId } : { projectId: project }), signal, providerId: "pi" }).then(catalog => ({
      models: catalog.models.map(({ id, model, displayName, isDefault, supportedReasoningEfforts }) =>
        ({ id, model, displayName, isDefault, reasoning: supportedReasoningEfforts.map(level => level.reasoningEffort) })),
      error: catalog.modelLoadError?.code ?? null,
    }), () => ({ models: [], error: "The Pi model catalog is unavailable." })),
    Promise.all(projectsInScope.map(async row => {
      const inputs = await Promise.all(row.sources.map(async ({ path, hostId: sourceHost, isDefault }) => {
        const source = { path, hostId: sourceHost, isDefault, defaultBranch: null };
        const remotes = local && sourceHost === config.primaryHostId
          ? Promise.resolve(run("git", path, ["remote", "-v"])).then(text =>
            (text ?? "").split(/\r?\n/).flatMap(line => /^\S+\s+(.+?)\s+\((?:fetch|push)\)$/.exec(line)?.[1] ?? []))
          : Promise.resolve([]);
        const repo = await bb.sdk.environments.list({ projectId: row.id, path, hostId: sourceHost, signal }).then(list => {
          const branches = [...new Set(list.filter(env => env.path === path && env.hostId === sourceHost && env.projectId === row.id)
            .flatMap(env => env.defaultBranch ? [env.defaultBranch] : []))];
          return branches.length === 1 ? { ...source, defaultBranch: branches[0] } : source;
        }, () => ({ ...source, error: "BB could not read this source." }));
        return { repo, remotes: await remotes };
      }));
      const urls = [row.gitRemoteUrl, ...inputs.flatMap(input => input.remotes)].flatMap(value => {
        const url = value && remoteUrl(value);
        return url ? [url] : [];
      });
      return { id: row.id, name: row.name, kind: row.kind, remotes: [...new Set(urls.map(url => url.host))],
        remoteUrls: [...new Set(urls.map(url => url.href))], repository: row.repository, repos: inputs.map(row => row.repo) };
    })),
    local ? run("kubectl", homedir(), ["config", "get-contexts", "-o", "name"]) : undefined,
    local ? review?.(programKeys, settings) : undefined,
  ]);
  const providers = new Map<string, (typeof offered)[number] | { id: string; machineProviderId?: string; configuredOnly: true }>();
  for (const row of [...offered, ...unrouted.flat()]) if (!providers.has(row.id)) providers.set(row.id, row);
  for (const { rule: { environmentProvider, machineProvider } } of placementRules) {
    if (!providers.has(environmentProvider)) providers.set(environmentProvider,
      { id: environmentProvider, machineProviderId: machineProvider, configuredOnly: true });
  }
  const forges = await Promise.all(forgeAdapters(settings.forgeProfiles).filter(adapter => adapter.enabled && !adapter.invalid)
    .map(async adapter => {
      const installed = local ? executable(adapter.program) === "executable" : "not-probed" as const;
      const status = installed === true && adapter.kind !== "command" ? authHosts(await run(adapter.program, homedir(), ["auth", "status"])) : new Map<string, boolean>();
      const hosts = new Set([...status.keys(), ...[adapter.refs.defaultHost, ...(adapter.profile?.remotes ?? []).map(profileHost)]
        .flatMap(host => host ? [host] : [])]);
      return { id: adapter.id, kind: adapter.kind, program: adapter.program, installed,
        hosts: [...hosts].map(host => ({ host, authed: status.get(host) ?? "unknown" as const })) };
    }));
  signal?.throwIfAborted();
  const claimed = new Set(forges.flatMap(adapter => adapter.hosts.map(row => row.host)));
  const programs = (reviewed?.() ?? []).map(file => ({
    key: file.key, path: file.path, status: executable(file.path),
    pin: !file.before ? "not-pinned" : !file.after ? "unavailable" : changedPin(file) ? "changed" : "current",
  }));
  const clusterContexts = contexts === undefined ? null : [...new Set(contexts.split(/\r?\n/).map(name => name.trim()).filter(Boolean))]
    .map(name => ({ name, kind: clusterContextKind(name) }));
  const shellPrograms = new Set(["git", "kubectl", ...settings.sendCommands.map(rule => rule.prefix.split(" ")[0])]);
  const cli = local ? [...shellPrograms].map(program => ({ program, status: executable(program) })) : [];
  return { hostId, projects: sources, environments: [...providers.values()], machines, pi, forges, programs, cli, clusterContexts,
    sharedRepositories, placementRules: placementRules.map(({ rule, projects }) => ({ id: rule.id, enabled: rule.enabled !== false, projects })),
    unclaimed: [...new Set(sources.flatMap(row => row.remotes))].filter(value => !claimed.has(value)) };
}

export function setupCommands(bb: BbPluginApi, setup: Setup, settings: () => Readonly<Settings>, asks: Asks, review: ReturnType<typeof reviewPrograms>) {
  return {
    "setup status": cliCommand({
      summary: "Show the first-run setup state",
      options: { json: { type: "boolean", description: "Return setup state as JSON" },
        detail: { type: "boolean", description: "Include setup thread and recorded checks" } },
      run({ options: { json, detail } }) {
        const status = setup.status();
        if (json || detail) return { exitCode: 0, stdout: JSON.stringify(status) };
        const line = {
          "not-started": "Tavern setup has not started. Open the Common room to set up with an agent.",
          "not-now": "Tavern is using its defaults. You can start setup from the Common room.",
          "in-progress": "Tavern setup is in progress. Open the setup thread from the Common room to continue.",
          done: "Tavern setup is complete. Open Settings if you want to make changes.",
        }[status.state];
        return { exitCode: 0, stdout: line };
      },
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
    "setup finish": cliCommand({
      summary: "Finish the setup interview with its read-back results",
      options: {
        settings: { type: "string", required: true, description: "Settings read-back result" },
        forges: { type: "string", required: true, description: "Forge check result, or why it was skipped" },
        placement: { type: "string", required: true, description: "Placement check result, or why it was skipped" },
      },
      run({ options }, { threadId }) {
        return { exitCode: 0, stdout: JSON.stringify(setup.finish(threadId, options)) };
      },
    }),
    "setup discover": cliCommand({
      summary: "Read projects, providers, Pi models and available forge adapters",
      options: { project: { type: "string", description: "Limit discovery to one project ID" },
        host: { type: "string", description: "Read provider catalogs for this host" } },
      async run({ options }, { signal }) {
        const result = await discoverSetup(bb, settings(), { ...options, signal }, { review });
        const stdout = JSON.stringify(result);
        if (Buffer.byteLength(stdout) > PLUGIN_CLI_OUTPUT_MAX_BYTES)
          throw new PluginCliError("Discovery is too large. Use --project to narrow the project list.");
        return { exitCode: 0, stdout };
      },
    }),
  };
}
