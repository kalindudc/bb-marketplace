import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { ToolInput } from "../../src/core/act.ts";
import { matchToolCall, type MatchContext } from "../../src/core/matcher.ts";
import { claimGrant, grantDirectory, guardPaused, recordGuardCall } from "../../src/guard/grants-file.ts";
import { guardLimits, positiveInteger } from "../../src/guard/limits.ts";
import { protectedPath } from "../../src/guard/protected-path.ts";
import { piAgentDir } from "../../src/host/guard-install.ts";
import { TAVERN, type PluginIdentity } from "../../src/plugin-id.ts";

export type ToolCallHook = (event: { toolName: string; input: ToolInput }, context: { cwd: string }) =>
  { block: true; reason: string } | undefined;
type Pi = { on(event: "tool_call", handler: ToolCallHook): void };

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

function githubFacts(env: NodeJS.ProcessEnv, timeout: number) {
  const readGh = (cwd: string, args: string[]) => {
    try {
      return execFileSync("gh", args, { cwd, env, timeout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch { return; }
  };
  const defaults = new Map<string, string | undefined>();
  const resolveRepositoryDefault: NonNullable<MatchContext["resolveRepositoryDefault"]> = ({ cwd, repository }) => {
    if (!/^(?:[\w.-]+\/)?[\w.-]+\/[\w.-]+$/.test(repository)) return;
    const key = JSON.stringify([cwd, repository]);
    if (!defaults.has(key)) {
      defaults.set(key, readGh(cwd, ["repo", "view", repository, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"]) || undefined);
    }
    return defaults.get(key);
  };
  const resolvePrBase: NonNullable<MatchContext["resolvePrBase"]> = ({ cwd, repository, selector }) => {
    if (selector.startsWith("-") || /[$`]/.test(selector)) return;
    const args = ["pr", "view", ...(selector === "current pull request" ? [] : [selector]), "--json", "baseRefName,url"];
    if (repository) args.push("--repo", repository);
    const result = readGh(cwd, args);
    if (!result) return;
    try {
      const { baseRefName, url } = JSON.parse(result);
      if (typeof baseRefName !== "string" || !baseRefName || typeof url !== "string") return;
      const { hostname, pathname } = new URL(url);
      const repo = /^\/([\w.-]+\/[\w.-]+)\/pull\/\d+\/?$/.exec(pathname)?.[1];
      if (!repo) return;
      const defaultBranch = resolveRepositoryDefault({ cwd, repository: hostname === "github.com" ? repo : `${hostname}/${repo}` });
      if (defaultBranch) return { base: baseRefName, defaultBranch };
    } catch { /* an unresolved base keeps the merge held */ }
  };
  return { resolvePrBase, resolveRepositoryDefault };
}

export default function tavernGuard(pi: Pi, identity: PluginIdentity = TAVERN, env = process.env): void {
  const dir = env[identity.guardVariable];
  if (!dir) return;
  pi.on("tool_call", ({ toolName, input }, { cwd }) => {
    const threadId = env.BB_THREAD_ID;
    const dataDir = dirname(dirname(dir));
    if (!threadId || !isAbsolute(dir) || grantDirectory(dataDir, threadId) !== dir) {
      return { block: true, reason: "Tavern could not identify this thread's guard files. Ask your Keeper to repair the Pi guard." };
    }
    const home = env.HOME || homedir();
    const roots = [dataDir, join(piAgentDir(env), "extensions", identity.piShimFolder)];
    const variable = identity.guardVariable;
    const timeout = positiveInteger(env[`${variable}_PR_TIMEOUT_MS`], guardLimits.prLookupTimeoutMs);
    const match = matchToolCall(toolName, input, {
      cwd, home, resolveGit, isSshPrivateKey, ...githubFacts(env, timeout), protectedWrite: (path, at) => protectedPath(path, at, home, roots),
    });
    if (match.kind === "none") return;
    const record = { threadId, at: Date.now(), match };
    const limit = positiveInteger(env[`${variable}_RECEIPT_BYTES`], guardLimits.callReceiptBytes);
    const paused = () => guardPaused(dataDir, env[`${variable}_QUEST`]);
    const pauseBlock = { block: true, reason: "Tavern is paused. Leave this call stopped until the user resumes work." } as const;
    if (match.kind === "refused") {
      recordGuardCall(dir, { ...record, decision: "refused" }, limit);
      const reason = match.fixedCommand ? `Run the lock-free plan instead: ${match.fixedCommand.replace(/\s*\n\s*/g, " ")}`
        : match.reason === "tavern-data" ? "Tavern data and guard files cannot be changed by agent tools."
        : "State force-unlock is not allowed.";
      return { block: true, reason };
    }
    if (match.kind === "recorded") {
      recordGuardCall(dir, { ...record, decision: "recorded" }, limit);
      return;
    }
    if (paused()) return pauseBlock;
    const grantId = claimGrant(dir, threadId, match.act.digest);
    if (paused()) return pauseBlock;
    if (grantId) {
      recordGuardCall(dir, { ...record, decision: "granted", grantId }, limit);
      return;
    }
    recordGuardCall(dir, { ...record, recordId: randomUUID(), decision: "held" }, limit);
    return { block: true, reason: `Tavern held ${match.kind}: call ${identity.toolPrefix}grant with digest ${match.act.digest}.` };
  });
}
