import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { cliCommand, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { AskView } from "../../core/ask.ts";
import { forgeAdapters, type DraftRequest, type ForgeAdapter, type ForgeLookup, type ForgeState, type RunForgeAsync } from "../../core/forges.ts";
import type { SettingChange, Settings } from "../../core/settings.ts";
import type { Database } from "../../store/db.ts";
import { readAsk } from "../../store/asks.ts";
import { readHeld } from "../../store/held-acts.ts";
import { inspectProgram, programRoots, runProgram } from "../ravens/program.ts";
import { SettingsRefusal } from "../settings/store.ts";

const commands = ["open", "state"] as const;
type Script = typeof commands[number];
type Pin = ReturnType<typeof inspectProgram> & { path: string };
const samePin = (a: Pin, b: Omit<Pin, "path">) => a.sha256 === b.sha256 && a.mode === b.mode;
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const states = new Set(["draft", "open", "merged", "closed"]);
const limits = (settings: Readonly<Settings>) => ({
  commandTimeoutMs: settings.prLookupTimeoutMs, outputBytes: settings.ravenOutputBytes, stderrBytes: settings.ravenStderrBytes,
});

function urlParts(adapter: ForgeAdapter, source: string) {
  const url = new URL(source);
  const [repo, number, ...tail] = url.pathname.split(adapter.refs.path);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    tail.length || !/^\/(?:[\w.-]+\/)+[\w.-]+$/.test(repo) || !/^\d+$/.test(number ?? "")) {
    throw new Error("Use a qualified HTTPS change URL for this forge.");
  }
  if (adapter.profile?.remotes?.length) {
    const route = (url.host + repo).toLowerCase();
    const serves = adapter.profile.remotes.some(remote => {
      const pattern = remote.replace(/^https?:\/\//, "").toLowerCase();
      return pattern.endsWith("/*") ? route.startsWith(pattern.slice(0, -1)) : route === pattern;
    });
    if (!serves) throw new Error("That URL is outside the forge profile’s remotes.");
  }
  return { url: url.href, number };
}

export function forgeCheckLabel(head: string | undefined, checked: readonly string[]) {
  if (!head) return "Current forge head could not be read.";
  if (!checked.length) return "Current head not checked.";
  return checked.includes(head) ? "Current head checked." : "Head changed since the recorded check.";
}

export function createForgeService(bb: BbPluginApi, db: Database) {
  const readPin = db.prepare<[string, Script], Pin>("SELECT path, sha256, mode FROM forge_pins WHERE profile_id = ? AND command = ?");
  const deletePins = db.prepare("DELETE FROM forge_pins");
  const insertPin = db.prepare("INSERT INTO forge_pins VALUES (?, ?, ?, ?, ?)");

  async function prepare(changes: readonly SettingChange[], next: Readonly<Settings>) {
    if (!changes.some(({ key }) => key === "forgeProfiles")) return;
    const scripts = forgeAdapters(next.forgeProfiles).flatMap(adapter => commands.flatMap(command => {
      const path = adapter.profile?.[command];
      return path ? [{ id: adapter.id, command, path }] : [];
    }));
    try {
      const roots = scripts.length ? await programRoots(bb) : [];
      const pending = await Promise.all(scripts.map(async ({ id, command, path }) => {
        const pin = { path, ...inspectProgram(path, roots) };
        await runProgram(path, limits(next), { namespace: "FORGE_", help: true });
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

  const runner = (settings: Readonly<Settings>, signal?: AbortSignal): RunForgeAsync => (program, cwd, args) =>
    new Promise(resolve => {
      const child = execFile(program, args, { cwd, signal, timeout: settings.prLookupTimeoutMs, maxBuffer: settings.ravenOutputBytes,
        encoding: "utf8", env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout) => resolve(error ? undefined : stdout.trim()));
      child.stdin?.end();
    });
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
    return { state: result.state, ...(typeof result.head === "string" && oid.test(result.head) ? { head: result.head.toLowerCase() } : {}) };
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
    const detail = checked.length ? forgeCheckLabel(head, checked) : "Current head not checked.";
    return { ...view, why: `${view.why} ${detail}` };
  }

  const commandsFor = (settings: () => Readonly<Settings>) => ({
    "forges check": cliCommand({
      summary: "Read one change’s state and head from an enabled forge",
      positionals: [{ name: "forge", description: "Forge adapter id", required: true },
        { name: "url", description: "Qualified HTTPS change URL", required: true }],
      async run({ positionals: { forge, url } }, { cwd, signal, threadId }) {
        if (threadId) throw new PluginCliError("Run this forge check outside an agent thread.");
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
  return { prepare, state, openDraft, showCheck, commandsFor };
}

export type ForgeService = ReturnType<typeof createForgeService>;
