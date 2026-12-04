import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { ToolInput } from "../../src/core/act.ts";
import { matchToolCall, type MatchContext } from "../../src/core/matcher.ts";
import { claimGrant, grantDirectory, recordGuardCall } from "../../src/guard/grants-file.ts";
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
    const match = matchToolCall(toolName, input, {
      cwd, home, resolveGit, protectedWrite: (path, at) => protectedPath(path, at, home, roots),
    });
    if (match.kind === "none") return;
    const record = { threadId, at: Date.now(), match };
    if (match.kind === "refused") {
      recordGuardCall(dir, { ...record, decision: "refused" });
      const reason = match.fixedCommand ? `Run the lock-free plan instead: ${match.fixedCommand.replace(/\s*\n\s*/g, " ")}`
        : match.reason === "tavern-data" ? "Tavern data and guard files cannot be changed by agent tools."
        : "State force-unlock is not allowed.";
      return { block: true, reason };
    }
    if (match.kind === "recorded") {
      recordGuardCall(dir, { ...record, decision: "recorded" });
      return;
    }
    const grantId = claimGrant(dir, threadId, match.act.digest);
    if (grantId) {
      recordGuardCall(dir, { ...record, decision: "granted", grantId });
      return;
    }
    recordGuardCall(dir, { ...record, recordId: randomUUID(), decision: "held" });
    return { block: true, reason: `Tavern held ${match.kind}: call ${identity.toolPrefix}grant with digest ${match.act.digest}.` };
  });
}
