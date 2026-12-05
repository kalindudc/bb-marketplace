import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { cliCommand, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { AskView } from "../../core/ask.ts";
import { forgeAdapters, type DraftRequest, type ForgeAdapter, type ForgeLookup, type ForgeState, type RunForgeAsync } from "../../core/forges.ts";
import { forgeChange, forgeCursor, forgeJson, forgeOid, forgeRepository, normalizeDeploy, normalizeEvent, parseForgePage,
  type FindChange, type WatchedChange, type WatchedCommit } from "../../core/forge-events.ts";
import { foundChange } from "../../core/forge-observations.ts";
import type { SettingChange, Settings } from "../../core/settings.ts";
import type { Database } from "../../store/db.ts";
import { readAsk } from "../../store/asks.ts";
import { knownGitHubDeployments } from "../../store/deploys.ts";
import { readHeld } from "../../store/held-acts.ts";
import { isSetupThread } from "../../store/setup.ts";
import { inspectProgram, inspectReviewedProgram, programRoots, runProgram, type ReviewedPins } from "../ravens/program.ts";
import { SettingsRefusal } from "../settings/store.ts";

export type ForgePollControl = { beforeCall(): void; rateLimited(until: number): void; oldestMerge?: number };

export function forgeResponse(output: string, stderr: string, now: number, fallback: number) {
  const split = /\r?\n\r?\n/.exec(output);
  const first = /^HTTP\/\S+\s+(\d+)/i.exec(output);
  const status = Number(first?.[1] ?? /\bHTTP\s+(429)\b/.exec(stderr)?.[1]);
  const headers = first && split ? output.slice(0, split.index) : "";
  const body = headers ? output.slice(split!.index + split![0].length) : output;
  const header = (name: string) => headers.split(/\r?\n/).find(line => line.toLowerCase().startsWith(name + ":"))?.slice(name.length + 1).trim();
  const remaining = header("x-ratelimit-remaining") ?? header("ratelimit-remaining");
  const reset = Number(header("x-ratelimit-reset") ?? header("ratelimit-reset")) * 1_000;
  const retry = header("retry-after");
  const retryAt = retry && (/^\d+$/.test(retry) ? now + Number(retry) * 1_000 : Date.parse(retry));
  const response = status === 403 || status === 200
    ? forgeJson(body) as { errors?: { type?: string }[]; message?: string } | undefined : undefined;
  const { errors, message } = response ?? {};
  const blocked = status === 429 || status === 403 && (remaining === "0" || retry !== undefined ||
    typeof message === "string" && /secondary rate limit/i.test(message)) ||
    Array.isArray(errors) && errors.some(error => error?.type === "RATE_LIMITED");
  const until = Math.max(typeof retryAt === "number" && Number.isFinite(retryAt) ? retryAt : 0, Number.isFinite(reset) ? reset : 0);
  return { body, blocked, until: blocked || remaining === "0" ? (until > now ? until : now + fallback) : undefined };
}

const commands = ["open", "state", "events", "deploys"] as const;
const versioned = (command: Script) => command === "events" || command === "deploys";
const jsonLines = (rows: readonly object[]) => rows.map(row => JSON.stringify(row) + "\n").join("");
type Script = typeof commands[number];
type Pin = ReturnType<typeof inspectProgram> & { path: string };
const samePin = (a: Pin, b: Omit<Pin, "path">) => a.sha256 === b.sha256 && a.mode === b.mode;
const states = new Set(["draft", "open", "merged", "closed"]);
const limits = (settings: Readonly<Settings>) => ({
  commandTimeoutMs: settings.prLookupTimeoutMs, outputBytes: settings.ravenOutputBytes, stderrBytes: settings.ravenStderrBytes,
});

function urlParts(adapter: ForgeAdapter, source: string) {
  const ref = forgeChange(source, adapter.refs.path);
  assertRemote(adapter, ref);
  return { url: ref.change, number: ref.selector, repository: ref.url };
}

function servesRemote(adapter: ForgeAdapter, { host, path }: { host: string; path: string }) {
  const route = `${host}/${path}`.toLowerCase();
  return adapter.profile?.remotes?.some(remote => {
    const pattern = remote.replace(/^https?:\/\//, "").toLowerCase();
    return pattern.endsWith("/*") ? route.startsWith(pattern.slice(0, -1)) : route === pattern;
  });
}

function assertRemote(adapter: ForgeAdapter, ref: { host: string; path: string }) {
  if (adapter.profile?.remotes?.length && !servesRemote(adapter, ref))
    throw new Error("That URL is outside the forge profile’s remotes.");
}

export function checkoutForge(origin: string | null, profiles: readonly unknown[]) {
  if (!origin) return null;
  const ssh = /^[^@/]+@([\w.-]+):(.+)$/.exec(origin);
  const parsed = URL.parse(ssh ? `ssh://${ssh[1]}/${ssh[2]}` : origin);
  if (!parsed?.hostname) return null;
  const host = parsed.hostname;
  const path = parsed.pathname.slice(1).replace(/\.git\/?$/, "").replace(/\/$/, "");
  const adapters = forgeAdapters(profiles).filter(row => row.enabled && !row.invalid);
  const found = adapters.find(row => servesRemote(row, { host, path })) ??
    adapters.find(row => !row.profile?.remotes?.length && row.refs.defaultHost === host);
  return found?.kind === "github" ? "GitHub" : found?.kind === "gitlab" ? "GitLab" : found?.id ?? null;
}

function repositoryFor(adapter: ForgeAdapter, source: string) {
  if (!adapter.refs.defaultHost && !source.startsWith("https://")) throw new Error("Use a qualified HTTPS repository URL for this forge.");
  const repo = forgeRepository(source, adapter.refs.defaultHost ?? "invalid.example");
  assertRemote(adapter, repo);
  return repo;
}

export function forgeCheckLabel(head: string | undefined, checked: readonly string[]) {
  if (!checked.length) return { state: "unchecked" } as const;
  if (!head) return { state: "unavailable" } as const;
  return checked.includes(head.toLowerCase()) ? { state: "checked", sha: head.slice(0, 6) } as const : { state: "changed" } as const;
}

export function createForgeService(bb: BbPluginApi, db: Database) {
  const readPin = db.prepare<[string, Script], Pin>("SELECT path, sha256, mode FROM forge_pins WHERE profile_id = ? AND command = ?");
  const deletePins = db.prepare("DELETE FROM forge_pins");
  const insertPin = db.prepare("INSERT INTO forge_pins VALUES (?, ?, ?, ?, ?)");

  const scripts = (settings: Readonly<Settings>) => forgeAdapters(settings.forgeProfiles).flatMap(adapter => commands.flatMap(command => {
    const path = adapter.profile?.[command];
    return path ? [{ id: adapter.id, command, path }] : [];
  }));

  async function prepare(changes: readonly SettingChange[], next: Readonly<Settings>, reviewed?: ReviewedPins) {
    if (!changes.some(({ key }) => key === "forgeProfiles")) return;
    const targets = scripts(next);
    try {
      const roots = targets.length ? await programRoots(bb) : [];
      const pending = await Promise.all(targets.map(async ({ id, command, path }) => {
        const pin = { path, ...inspectReviewedProgram(path, roots, reviewed) };
        const help = await runProgram(path, limits(next), { namespace: "FORGE_", help: true });
        const marker = `tavern-forge-${command}: 1`;
        if (versioned(command) && !help.split(/\r?\n/).includes(marker)) throw new Error(`Forge command help must include ${marker}.`);
        if (!samePin(pin, inspectProgram(path, roots))) throw new Error("Forge command changed during its help check.");
        return { id, command, pin };
      }));
      return () => {
        deletePins.run();
        for (const { id, command, pin } of pending) insertPin.run(id, command, pin.path, pin.sha256, pin.mode);
      };
    } catch (error) {
      throw new SettingsRefusal(error instanceof Error ? error.message : "Forge command could not be pinned.");
    }
  }

  const runner = (settings: Readonly<Settings>, signal?: AbortSignal, poll?: ForgePollControl): RunForgeAsync => async (program, cwd, args) => {
    poll?.beforeCall();
    return new Promise((resolve, reject) => {
      const include = poll && args[0] === "api";
      const child = execFile(program, include ? [...args, "--include"] : args,
        { cwd, signal, timeout: settings.prLookupTimeoutMs, maxBuffer: settings.ravenOutputBytes,
          encoding: "utf8", env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" } },
        (error, stdout, stderr) => {
          if (!include) { resolve(error ? undefined : stdout.trim()); return; }
          try {
            const response = forgeResponse(stdout, stderr, Date.now(), settings.forgeRetryMaxSeconds * 1_000);
            if (response.until) poll.rateLimited(response.until);
            if (response.blocked) throw new Error("Forge rate limit reached.");
            resolve(error ? undefined : response.body.trim());
          } catch (error) { reject(error); }
        });
      child.stdin?.end();
    });
  };
  function adapterFor(id: string, settings: Readonly<Settings>) {
    const adapter = forgeAdapters(settings.forgeProfiles).find(item => item.id === id && item.enabled && !item.invalid);
    if (!adapter) throw new Error("Choose an enabled forge adapter.");
    return adapter;
  }
  async function runPinned(adapter: ForgeAdapter, command: Script, settings: () => Readonly<Settings>,
    cwd: string, env: Record<string, string>, text?: string, signal?: AbortSignal) {
    const pin = readPin.get(adapter.id, command);
    if (!pin || pin.path !== adapter.profile?.[command]) throw new Error("Forge command is not pinned; save the profile to pin it.");
    const roots = await programRoots(bb);
    const current = settings(), sameAdapter = adapterFor(adapter.id, current);
    const latest = readPin.get(adapter.id, command);
    if (!latest || latest.path !== pin.path || sameAdapter.profile?.[command] !== pin.path || !samePin(pin, latest)) {
      throw new Error("Forge profile changed before the command ran.");
    }
    let valid = false;
    try { valid = samePin(pin, inspectProgram(pin.path, roots)); } catch { /* no longer a trusted executable */ }
    if (!valid) throw new Error("Forge command changed since it was pinned; save the profile again to re-pin.");
    return runProgram(pin.path, limits(current), { namespace: "FORGE_", cwd, env, text, signal });
  }

  async function state(id: string, query: ForgeLookup, settings: () => Readonly<Settings>, signal?: AbortSignal): Promise<ForgeState> {
    signal?.throwIfAborted();
    const current = settings(), adapter = adapterFor(id, current);
    let result: ForgeState | undefined;
    if (adapter.profile?.state) {
      const host = adapter.refs.defaultHost;
      const selector = query.selector.startsWith("https://") ? query.selector
        : host && query.repository && /^\d+$/.test(query.selector)
          ? `https://${query.repository.startsWith(host + "/") ? query.repository : host + "/" + query.repository}${adapter.refs.path}${query.selector}` : "";
      if (!selector) throw new Error("Use a qualified change URL to read this forge's state.");
      const { url, number } = urlParts(adapter, selector);
      const output = await runPinned(adapter, "state", settings, query.cwd, { URL: url, PR_NUMBER: number }, undefined, signal);
      const [status, head] = output.trim().split(/\r?\n/).at(-1)!.trim().split(/\s+/);
      if (states.has(status)) result = { state: status as ForgeState["state"], head };
    } else {
      if (query.selector.startsWith("https://")) urlParts(adapter, query.selector);
      result = await adapter.state?.(runner(current, signal), query);
    }
    if (!result) throw new Error("The enabled forge did not return a change state.");
    return { state: result.state, ...(typeof result.head === "string" && forgeOid.test(result.head) ? { head: result.head.toLowerCase() } : {}) };
  }

  async function openDraft(id: string, query: DraftRequest, settings: () => Readonly<Settings>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const current = settings(), adapter = adapterFor(id, current);
    const output = adapter.profile?.open ? await runPinned(adapter, "open", settings, query.cwd, {
      REMOTE: query.remote, BASE: query.base, HEAD: query.head, TITLE: query.title, DRAFT: "1",
    }, query.body, signal) : await adapter.openDraft?.(runner(current, signal), query);
    const url = output?.match(/https:\/\/[^\s<>"']+/g)?.at(-1)?.replace(/[.,;:!?)\]}]+$/, "");
    if (!url) throw new Error("The enabled forge did not return a draft change URL.");
    return { url: urlParts(adapter, url).url };
  }

  async function watch(id: string, cwd: string, changes: readonly WatchedChange[], cursor: string | undefined,
    settings: () => Readonly<Settings>, signal?: AbortSignal, poll?: ForgePollControl) {
    signal?.throwIfAborted();
    const current = settings(), adapter = adapterFor(id, current), textBytes = current.forgeEventTextBytes;
    const watched = changes.map(({ url, head }) => {
      if (head !== undefined && !forgeOid.test(head)) throw new Error("Use a full head commit id.");
      return { url: urlParts(adapter, url).url, head };
    });
    cursor = forgeCursor(cursor);
    if (adapter.profile?.events) {
      const urls = new Set(watched.map(item => item.url));
      poll?.beforeCall();
      const output = await runPinned(adapter, "events", settings, cwd, { CONTRACT: "1", CURSOR: cursor }, jsonLines(watched), signal);
      return parseForgePage(output, row => {
        const event = normalizeEvent(row, textBytes);
        return event && urls.has(event.change) ? event : undefined;
      });
    }
    if (adapter.watch) return adapter.watch(runner(current, signal, poll), { cwd, changes: watched, cursor, textBytes, readViewer: !!poll });
    throw new Error("This forge does not advertise watch.");
  }

  async function deploys(id: string, cwd: string, commits: readonly WatchedCommit[], cursor: string | undefined,
    settings: () => Readonly<Settings>, signal?: AbortSignal, poll?: ForgePollControl) {
    signal?.throwIfAborted();
    const current = settings(), adapter = adapterFor(id, current), textBytes = current.forgeEventTextBytes;
    const watched = commits.map(commit => {
      const { url: repository } = repositoryFor(adapter, commit.repository);
      if (!forgeOid.test(commit.sha)) throw new Error("Use a full deployment commit id.");
      const ref = commit.change ? urlParts(adapter, commit.change) : undefined;
      if (ref && ref.repository !== repository) throw new Error("The change and deployment must belong to the same repository.");
      return { repository, sha: commit.sha.toLowerCase(), change: ref?.url };
    });
    cursor = forgeCursor(cursor);
    if (adapter.profile?.deploys) {
      poll?.beforeCall();
      const output = await runPinned(adapter, "deploys", settings, cwd, { CONTRACT: "1", CURSOR: cursor }, jsonLines(watched), signal);
      return parseForgePage(output, row => {
        const event = normalizeDeploy(row, textBytes);
        if (!event) return;
        if (!poll) return watched.some(item => item.sha === event.sha && (!event.change || item.change === event.change)) ? event : undefined;
        if (!event.change) return event;
        try {
          const repository = forgeChange(event.change, adapter.refs.path).url;
          if (watched.some(item => item.repository === repository)) return event;
        } catch { return; }
      });
    }
    if (adapter.deploys) return adapter.deploys(runner(current, signal, poll), {
      cwd, commits: watched, cursor, textBytes, byRepository: !!poll,
      ...(adapter.kind === "github" && poll?.oldestMerge !== undefined && { githubWindow: {
        since: poll.oldestMerge, known: (repository, ids) => knownGitHubDeployments(db, id, repository, ids),
      } }),
    });
    throw new Error("This forge does not advertise deploys.");
  }

  async function find(id: string, query: FindChange, settings: () => Readonly<Settings>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!query.head || query.head.startsWith("-") || /[\x00-\x20\x7f]/.test(query.head)) throw new Error("Use a branch name to find an open change.");
    const current = settings(), adapter = adapterFor(id, current), repository = repositoryFor(adapter, query.repository);
    if (adapter.profile?.events) {
      const output = await runPinned(adapter, "events", settings, query.cwd,
        { CONTRACT: "1", CURSOR: "", OPERATION: "find" }, jsonLines([{ url: repository.url, head: query.head }]), signal);
      const { events } = parseForgePage(output, row => {
        const event = normalizeEvent(row, current.forgeEventTextBytes);
        if (event?.kind === "state" && (event.state === "draft" || event.state === "open")) {
          return foundChange(event.change, adapter.refs.path, repository);
        }
      });
      const urls = [...new Set(events)];
      return urls.length === 1 ? urls[0] : undefined;
    }
    return adapter.find?.(runner(current, signal), { ...query, repository: repository.url });
  }

  async function ownership(id: string, cwd: string, url: string, head: string, settings: () => Readonly<Settings>) {
    const adapter = adapterFor(id, settings());
    const { repository, url: change } = urlParts(adapter, url);
    if (await find(id, { cwd, repository, head }, settings) !== change) return;
    const run = runner(settings());
    const repo = forgeChange(change, adapter.refs.path);
    const parse = (raw?: string): any => raw && JSON.parse(raw);
    if (adapter.kind === "github") {
      const [pr, user] = await Promise.all([
        run("gh", cwd, ["pr", "view", change, "--json", "url,author,headRefName,headRefOid,isCrossRepository,createdAt"]),
        run("gh", cwd, ["api", "--hostname", repo.host, "user"]),
      ]).then(values => values.map(parse));
      if (pr?.url === change && pr?.isCrossRepository === false && typeof user?.login === "string" &&
          !pr.author?.is_bot && pr.author?.login === user.login && pr.headRefName === head) return { head: pr.headRefOid, createdAt: pr.createdAt };
    }
    if (adapter.kind === "gitlab") {
      const [mr, user] = await Promise.all([
        run("glab", cwd, ["mr", "view", repo.selector, "-F", "json", "--repo", repository]),
        run("glab", cwd, ["api", "--hostname", repo.host, "user"]),
      ]).then(values => values.map(parse));
      if (mr?.web_url === change && typeof user?.id === "number" && !user.bot && mr.author?.id === user.id &&
          mr.source_branch === head && Number.isSafeInteger(mr.source_project_id) &&
          mr.source_project_id === mr.target_project_id) return { head: mr.sha ?? mr.diff_refs?.head_sha, createdAt: mr.created_at };
    }
    if (adapter.profile?.state) {
      const output = await runPinned(adapter, "state", settings, cwd, { URL: change, PR_NUMBER: repo.selector, OPERATION: "ownership" });
      const row = parse(output.trim());
      if (row?.url === change && row.repository === repository && row.branch === head &&
          typeof row.viewer === "string" && row.viewer && row.author === row.viewer) return { head: row.head, createdAt: row.createdAt };
    }
  }

  async function reviewTarget(review: import("../../core/own-review.ts").Review, cwd: string, settings: () => Readonly<Settings>) {
    if ("url" in review && !review.comment) return review.url;
    const run = runner(settings());
    const parse = (raw?: string): any => raw && JSON.parse(raw);
    if ("thread" in review) {
      const row = parse(await run("gh", cwd, ["api", "graphql", "--hostname", review.host, "-f",
        "query=query($thread:ID!) { node(id:$thread) { ... on PullRequestReviewThread { pullRequest { url } } } }",
        "-f", `thread=${review.thread}`]));
      const url = row?.data?.node?.pullRequest?.url;
      if (typeof url === "string" && forgeChange(url, "/pull/").host === review.host) return url;
      return;
    }
    const ref = forgeChange(review.url, "/pull/");
    const comment = parse(await run("gh", cwd, ["api", "--hostname", ref.host, `repos/${ref.path}/pulls/comments/${review.comment}`]));
    const path = typeof comment?.pull_request_url === "string" && new URL(comment.pull_request_url).pathname;
    if (path === `/repos/${ref.path}/pulls/${ref.selector}` || path === `/api/v3/repos/${ref.path}/pulls/${ref.selector}`) return review.url;
  }

  async function showCheck(view: AskView | null, settings: () => Readonly<Settings>): Promise<AskView | null> {
    if (!view?.exact || view.status !== "open" || view.exact.kind !== "merge") return view;
    const id = readAsk(db, view.id)?.heldActId;
    const act = id && readHeld(db, id);
    const query = act && act.match.forge;
    if (!act || !query) return view;
    const checked = db.prepare<[string], { sha: string }>(`SELECT DISTINCT commit_sha AS sha FROM verdicts
      WHERE quest_id = ? AND result = 'verified' AND maker_confirmed = 1`).all(act.questId).map(row => row.sha.toLowerCase());
    let head: string | undefined;
    try { if (checked.length) head = (await state(query.id, { ...query, cwd: view.exact.cwd }, settings)).head; }
    catch { /* a failed read must not claim a checked head */ }
    return { ...view, exact: { ...view.exact, headCheck: forgeCheckLabel(head, checked) } };
  }

  const commandsFor = (settings: () => Readonly<Settings>) => ({
    "forges watch": cliCommand({
      summary: "Read reviews, threads, checks and merge events for one change",
      positionals: [{ name: "forge", description: "Forge adapter id", required: true },
        { name: "url", description: "Qualified HTTPS change URL", required: true }],
      async run({ positionals: { forge, url } }, { cwd, signal, threadId }) {
        if (threadId) throw new PluginCliError("Run this forge check outside an agent thread.");
        try {
          return { exitCode: 0, stdout: JSON.stringify(await watch(forge, cwd ?? homedir(), [{ url }], undefined, settings, signal)) };
        } catch (error) {
          throw new PluginCliError(error instanceof Error ? error.message : "Could not watch this change.");
        }
      },
    }),
    "forges deploys": cliCommand({
      summary: "Read deployments for a change or for a commit on the current origin",
      positionals: [{ name: "forge", description: "Forge adapter id", required: true },
        { name: "ref", description: "Qualified HTTPS change URL or full commit id", required: true }],
      async run({ positionals: { forge, ref } }, { cwd = homedir(), signal, threadId }) {
        if (threadId) throw new PluginCliError("Run this forge check outside an agent thread.");
        try {
          const adapter = adapterFor(forge, settings());
          let commit: WatchedCommit;
          if (forgeOid.test(ref)) {
            const remote = await runner(settings(), signal)("git", cwd, ["config", "--get", "remote.origin.url"]);
            if (!remote) throw new Error("A bare commit id needs a forge repository at remote.origin.url.");
            const repository = remote.replace(/^git@([^:]+):/, "https://$1/").replace(/^ssh:\/\/(?:git@)?/, "https://").replace(/\.git$/, "");
            commit = { repository, sha: ref };
          } else {
            const { url, repository } = urlParts(adapter, ref);
            const page = await watch(forge, cwd, [{ url }], undefined, settings, signal);
            const state = page.events.filter(event => event.kind === "state").at(-1);
            if (state?.kind !== "state") throw new Error("This forge did not return the change's commit id.");
            const sha = state.state === "merged" ? state.mergeCommit : state.head;
            if (!sha) throw new Error("This forge did not return the change's commit id.");
            commit = { repository, sha, change: url };
          }
          return { exitCode: 0, stdout: JSON.stringify(await deploys(forge, cwd, [commit], undefined, settings, signal)) };
        } catch (error) {
          throw new PluginCliError(error instanceof Error ? error.message : "Could not read deployments.");
        }
      },
    }),
    "forges check": cliCommand({
      summary: "Read one change’s state and head from an enabled forge",
      positionals: [{ name: "forge", description: "Forge adapter id", required: true },
        { name: "url", description: "Qualified HTTPS change URL", required: true }],
      async run({ positionals: { forge, url } }, { cwd, signal, threadId }) {
        if (threadId && !isSetupThread(db, threadId)) throw new PluginCliError("Run this forge check outside an agent thread or from Tavern setup.");
        try {
          urlParts(adapterFor(forge, settings()), url);
          const result = await state(forge, { cwd: cwd ?? homedir(), selector: url }, settings, signal);
          return { exitCode: 0, stdout: JSON.stringify({ forge, url, ...result }) };
        } catch (error) {
          throw new PluginCliError(error instanceof Error ? error.message : "Could not read forge state.");
        }
      },
    }),
  });
  return { prepare, scripts, readPin: (id: string, command: Script) => readPin.get(id, command), state, openDraft, watch, deploys, find, ownership, reviewTarget, showCheck, commandsFor, adapterFor, runner };
}

export type ForgeService = ReturnType<typeof createForgeService>;
