import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { ToolInput } from "../../src/core/act.ts";
import { forgeAdapters } from "../../src/core/forges.ts";
import { ownReview } from "../../src/core/own-review.ts";
import { gitCommitDirectories, literalDraftArgv, literalForgeArgv, matchToolCall, type MatchContext } from "../../src/core/matcher.ts";
import { invocationDigest } from "../../src/core/act.ts";
import { claimGrant, grantDirectory, guardPaused, recordGuardCall, type GuardRecord } from "../../src/guard/grants-file.ts";
import { readGuardPolicy } from "../../src/guard/policy-file.ts";
import { guardLimits, positiveInteger } from "../../src/guard/limits.ts";
import { protectedPath } from "../../src/guard/protected-path.ts";
import { piAgentDir } from "../../src/host/guard-install.ts";
import { TAVERN, type PluginIdentity } from "../../src/plugin-id.ts";

export type ToolCallHook = (event: { toolName: string; input: ToolInput; toolCallId?: string }, context: { cwd: string }) => Block | undefined | Promise<Block | undefined>;
type Block = { block: true; reason: string };
export type ToolResultHook = (event: { toolCallId: string; isError: boolean; content: { type: string; text?: string }[] }) => Promise<void>;
export type ContextHook = (event: { messages: readonly unknown[] }) => Promise<{ messages: unknown[] } | undefined>;
type Pi = {
  on(event: "tool_call", handler: ToolCallHook): void;
  on(event: "context", handler: ContextHook): void;
  on(event: "tool_result", handler: ToolResultHook): void;
};

// Exact tools that would start helpers, waits or asks outside the Keeper's ledger.
type KeeperRedirect = { tool: "hire" | "wake" | "ask"; kind?: "schedule-wake" | "cancel-wake" | "ask" };
const keeperRedirects = new Map<string, KeeperRedirect>([
  ["spawn", { tool: "hire" }],
  ["bb_workflow_run", { tool: "hire" }],
  ["subagent", { tool: "hire" }],
  ["Agent", { tool: "hire" }],
  ["Task", { tool: "hire" }],
  ["ScheduleWakeup", { tool: "wake", kind: "schedule-wake" }],
  ["CancelWakeup", { tool: "wake", kind: "cancel-wake" }],
  ["AskUserQuestion", { tool: "ask", kind: "ask" }],
]);

const resolveGit: NonNullable<MatchContext["resolveGit"]> = ({ cwd, remote }) => {
  let rows: string;
  try {
    rows = execFileSync("git", ["for-each-ref", "--format=%(HEAD)%09%(refname)%09%(symref)%09%(push:remotename)%09%(push:remoteref)",
      "refs/heads", "refs/remotes"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    // A checkout can have no Git metadata; the matcher treats unresolved pushes conservatively.
    return;
  }
  const refs = rows.split("\n").map((line) => line.split("\t"));
  const [, current, , pushRemote, pushRef] = refs.find(([head]) => head === "*") ?? [];
  const rem = remote ?? (pushRemote || "origin");
  const prefix = `refs/remotes/${rem}/`;
  const defaultRef = refs.find(([, ref]) => ref === `${prefix}HEAD`)?.[2];
  return {
    currentBranch: current?.replace(/^refs\/heads\//, ""),
    defaultBranch: defaultRef?.startsWith(prefix) ? defaultRef.slice(prefix.length) : undefined,
    pushBranches: pushRef && pushRemote === rem ? [pushRef] : undefined,
  };
};

function isSshPrivateKey(path: string): boolean | undefined {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
    try {
      if (!fstatSync(fd).isFile()) return false;
      const header = Buffer.alloc(128);
      const length = readSync(fd, header);
      return /^(?:-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----|PuTTY-User-Key-File-)/.test(header.toString("ascii", 0, length));
    } finally {
      closeSync(fd);
    }
  } catch { return; }
}

function headReflog(cwd: string): string {
  try {
    return execFileSync("git", ["reflog", "-1", "--no-show-signature", "--format=%H %gs", "HEAD"], {
      cwd, timeout: 1_000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch { return ""; }
}

export default function tavernGuard(pi: Pi, identity: PluginIdentity = TAVERN, env = process.env): void {
  const dir = env[identity.guardVariable];
  if (!dir) return;
  const token = env[`${identity.guardVariable}_STANDING`];
  const keeper = env[`${identity.guardVariable}_KEEPER`];
  if (token && env.BB_SERVER_URL && env.BB_THREAD_ID) {
    const threadId = env.BB_THREAD_ID;
    const serverUrl = env.BB_SERVER_URL;
    let warned = false;
    pi.on("context", async ({ messages }) => {
      try {
        const url = new URL(`/api/v1/plugins/${identity.pluginId}/rpc/standing.get`, serverUrl);
        const response = await fetch(url, {
          method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
          body: JSON.stringify({ threadId, token }), signal: AbortSignal.timeout(2_000),
        });
        if (!response.ok) throw new Error("Standing unavailable");
        const body = await response.json();
        const text = body?.result?.text;
        if (typeof text !== "string" || !text) throw new Error("Invalid standing");
        warned = false;
        return { messages: [...messages, { role: "system", content: [{ type: "text", text }], timestamp: Date.now() }] };
      } catch {
        if (!warned) console.warn("Tavern: live standing unavailable for this call.");
        warned = true;
      }
    });
  }
  const drafts = new Map<string, { argv: string[]; record: GuardRecord; limit: number }>();
  async function workReceipt(argv: string[], draftUrl?: string, timeout = guardLimits.prLookupTimeoutMs, receiptId?: string) {
    if (!token || !env.BB_SERVER_URL || !env.BB_THREAD_ID) return false;
    try {
      const url = new URL(`/api/v1/plugins/${identity.pluginId}/rpc/work.guard`, env.BB_SERVER_URL);
      const response = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
        body: JSON.stringify({ threadId: env.BB_THREAD_ID, token, argv, draftUrl, receiptId }), signal: AbortSignal.timeout(timeout),
      });
      return response.ok && (await response.json())?.result?.allowed === true;
    } catch { return false; }
  }
  async function reportKeeper(method: "keeper.commit" | "keeper.delegate", redirect?: KeeperRedirect["kind"], sha?: string) {
    if (!token || !env.BB_SERVER_URL || !env.BB_THREAD_ID) return;
    try {
      const url = new URL(`/api/v1/plugins/${identity.pluginId}/rpc/${method}`, env.BB_SERVER_URL);
      await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
        body: JSON.stringify({ threadId: env.BB_THREAD_ID, token, redirect, sha }), signal: AbortSignal.timeout(2_000) });
    } catch { /* A missing History entry must not change the tool decision. */ }
  }

  const keeperCommits = new Map<string, [cwd: string, previous: string][]>();
  function watchCommit(toolCallId: string | undefined, toolName: string, input: ToolInput, cwd: string): undefined {
    if (!token || (keeper && keeper !== "quest") || !toolCallId ||
        toolName !== "bash" || typeof input.command !== "string" || !input.command.includes("commit")) return;
    const candidates = [...gitCommitDirectories(input.command, cwd)].map((dir): [string, string] => [dir, headReflog(dir)]);
    if (candidates.length) keeperCommits.set(toolCallId, candidates);
  }
  if (token) pi.on("tool_result", async ({ toolCallId, isError, content }) => {
    const candidates = keeperCommits.get(toolCallId);
    keeperCommits.delete(toolCallId);
    const commits = new Set(candidates?.flatMap(([cwd, previous]) => {
      const head = headReflog(cwd);
      const sha = head !== previous && /^([\da-f]{40,64}) commit[: (]/.exec(head)?.[1];
      return sha ? [sha] : [];
    }));
    for (const sha of commits) await reportKeeper("keeper.commit", undefined, sha);
    const draft = drafts.get(toolCallId);
    drafts.delete(toolCallId);
    if (!draft || isError) return;
    const urls = new Set(content.flatMap(part => part.type === "text" ? part.text?.match(/https:\/\/[^\s<>"']+/g) ?? [] : []));
    if (urls.size !== 1) return;
    const [draftUrl] = urls;
    recordGuardCall(dir, { ...draft.record, draftUrl }, draft.limit);
    await workReceipt(draft.argv, draftUrl);
  });
  pi.on("tool_call", ({ toolName, input, toolCallId }, { cwd }) => {
    const threadId = env.BB_THREAD_ID;
    const dataDir = dirname(dirname(dir));
    if (!threadId || !isAbsolute(dir) || grantDirectory(dataDir, threadId) !== dir) {
      return { block: true, reason: "Tavern could not identify this thread's guard files. Ask your Keeper to repair the Pi guard." };
    }
    const redirect = keeper === "quest" || keeper === "outpost" || keeper === "home" ? keeperRedirects.get(toolName) : undefined;
    if (redirect) {
      const prefix = identity.toolPrefix;
      const tool = prefix + (keeper === "home" && redirect.tool === "hire" ? "start" : redirect.tool);
      const reason = redirect.kind === "schedule-wake"
        ? input.until
          ? `${tool} does not run shell checks or commands. Register the pull request with ${prefix}work to follow forge events, or set a timed ${tool} for a manual check.`
          : `Use ${tool} with action: "schedule" and at (ISO time) or inMinutes (whole minutes).`
        : redirect.kind === "cancel-wake"
          ? `Use ${tool} with action: "list", then "cancel" by ID, one at a time. It cannot cancel wakes made outside Tavern.`
        : redirect.kind === "ask"
          ? `Use ${tool} with action: "ask" and questions. Give each question up to three options (label and detail) and a one-based recommendation. For multiple picks, split the decision into questions; for a preview, describe it in the option detail.`
        : keeper === "home" ? `Tavern Keepers start quests with ${tool}, not outside helpers.`
          : `Tavern Keepers hire workers with ${tool} (job and brief), so the quest can track, check and release them.`;
      return reportKeeper("keeper.delegate", redirect.kind).then((): Block => ({
        block: true, reason: `${reason} This call did not run.`,
      }));
    }
    const home = env.HOME || homedir();
    const roots = [dataDir, join(piAgentDir(env), "extensions", identity.piShimFolder)];
    const variable = identity.guardVariable;
    const setup = env[`${variable}_SETUP`] === "1";
    const timeout = positiveInteger(env[`${variable}_PR_TIMEOUT_MS`], guardLimits.prLookupTimeoutMs);
    let policy;
    try { policy = readGuardPolicy(dataDir); }
    catch { return { block: true, reason: "Tavern could not read the forge guard rules. Ask your Keeper to repair the Pi guard." }; }
    const match = matchToolCall(toolName, input, {
      cwd, home, policy, resolveGit, isSshPrivateKey, holdForgeMerges: !!token || setup,
      runForge(program, cwd, args) {
        try { return execFileSync(program, args, { cwd, env, timeout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
        catch { return; }
      },
      protectedWrite: (path, at) => protectedPath(path, at, home, [...roots, ...policy.pinnedPrograms]),
    });
    const watch = () => watchCommit(toolCallId, toolName, input, cwd);
    if (match.kind === "none") return watch();
    const record = { threadId, at: Date.now(), match };
    const limit = positiveInteger(env[`${variable}_RECEIPT_BYTES`], guardLimits.callReceiptBytes);
    const paused = () => guardPaused(dataDir, env[`${variable}_QUEST`]);
    const pauseBlock = { block: true, reason: "Tavern is paused. Leave this call stopped until the user resumes work." } as const;
    if (match.kind === "refused") {
      recordGuardCall(dir, { ...record, decision: "refused" }, limit);
      const reason = match.fixedCommand ? `Run the lock-free plan instead: ${match.fixedCommand.replace(/\s*\n\s*/g, " ")}`
        : match.reason === "tavern-data" ? "Tavern data, guard files and pinned programs cannot be changed by agent tools."
        : "State force-unlock is not allowed.";
      return { block: true, reason };
    }
    const argv = token && match.shell && literalForgeArgv(match.shell.source);
    const adapters = argv ? forgeAdapters(policy.profiles) : [];
    if (match.kind === "recorded") {
      const draftArgv = token && match.shell && literalDraftArgv(match.shell.source);
      const draftAdapters = draftArgv ? forgeAdapters(policy.profiles) : [];
      if (toolCallId && draftArgv && draftAdapters.some(a => a.enabled && a.program === draftArgv[0] && a.classify(draftArgv.slice(1))?.kind === "draft")) {
        drafts.set(toolCallId, { argv: draftArgv, record: { ...record, decision: "recorded" }, limit });
      }
      recordGuardCall(dir, { ...record, decision: "recorded" }, limit);
      return watch();
    }
    const hold = (): Block | undefined => {
      if (paused()) return pauseBlock;
      let refused: string | undefined;
      const grantId = claimGrant(dir, threadId, match.act.digest, invocationDigest(match.act), (id, reason) => {
        refused = reason;
        recordGuardCall(dir, { ...record, decision: "refused-at-use", grantId: id, reason }, limit);
      });
      if (refused) return { block: true, reason: `Tavern refused this approval at use: ${refused}` };
      if (paused()) return pauseBlock;
      if (grantId) {
        recordGuardCall(dir, { ...record, decision: "granted", grantId }, limit);
        return watch();
      }
      recordGuardCall(dir, { ...record, recordId: randomUUID(), decision: "held" }, limit, setup);
      return { block: true, reason: setup ? `Tavern held ${match.kind}. Wait for the user to decide in this setup thread.`
        : `Tavern held ${match.kind}: call ${identity.toolPrefix}grant with digest ${match.act.digest}.${match.kind === "production" ? " If this is your own Keeper act, include review {change, why, undo} for the user’s card." : ""}` };
    };
    if (match.kind === "send" && match.effects.length === 1 && argv && !paused() && ownReview(argv, adapters)) {
      return workReceipt(argv, undefined, timeout, randomUUID()).then(allowed => {
        if (!allowed || paused()) return hold();
        recordGuardCall(dir, { ...record, decision: "recorded" }, limit);
        return watch();
      });
    }
    return hold();
  });
}
