import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { access, realpath } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const flags = ["-c", "core.fsmonitor=false", "-c", "core.attributesFile=/dev/null", "--no-optional-locks", "--no-replace-objects"];
const options = (cwd: string) => ({ cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", LC_ALL: "C" } });
const git = (cwd: string, args: string[]) => run("git", [...flags, ...args], options(cwd));
type GitError = { code?: unknown; stdout?: string; stderr?: string };
// Exit 129 is git's usage error: an option this git does not implement.
const unsupported = (error: unknown) => (error as GitError).code === 129;

export async function checkoutInfo(path: string, checkedCommit?: string) {
  const [head, origin] = await Promise.all([
    git(path, ["rev-parse", "--verify", "HEAD"]).then(result => result.stdout.trim(), () => null),
    git(path, ["config", "--get", "remote.origin.url"]).then(result => result.stdout.trim(), () => null),
  ]);
  if (!checkedCommit || !head || checkedCommit === head) return { head, origin };
  const descendant = await git(path, ["merge-base", "--is-ancestor", checkedCommit, head]).then(() => true, () => false);
  if (descendant) return { head, origin };
  // The worktree's HEAD reflog crosses branches; only the current branch's reflog can link an amend to this work.
  const branch = await git(path, ["symbolic-ref", "-q", "HEAD"]).then(result => result.stdout.trim(), () => null);
  const replaced = branch && await git(path, ["log", "-g", "--format=%H", branch, "--"])
    .then(result => result.stdout.split("\n").includes(checkedCommit), () => false);
  return { head: replaced ? head : null, origin };
}

type Checkout = { status: "clean"; tree: string } | { status: "dirty" } | { status: "moved" };

export async function checkCheckout(path: string, commit?: string): Promise<Checkout> {
  let filters: string[] = [];
  try {
    // Tracked and repo-local attributes still apply with global attributes disabled.
    // Each NUL-terminated entry is "key\nvalue"; --name-only is not available in every git.
    const config = await git(path, ["config", "--null", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"]);
    filters = [...new Set(config.stdout.split("\0").filter(Boolean).map(entry => entry.split("\n", 1)[0]))]
      .flatMap((key) => ["-c", `${key}=${key.endsWith(".required") ? "false" : ""}`]);
  } catch (error) {
    // Exit 1 with no output means no filter is configured; a git may still print warnings on stderr.
    if ((error as GitError).code !== 1 || (error as GitError).stdout) throw error;
  }
  const status = [...filters, "status", "--porcelain=v2", "--branch", "--no-renames", "--untracked-files=all"];
  const { stdout } = await git(path, [...status, "--ignore-submodules=none"]).catch(async (error: unknown) => {
    // Without submodules the option changes nothing, so a git that lacks it can run the same check.
    if (!unsupported(error) || await hasSubmodules(path)) throw error;
    return git(path, status);
  });
  const lines = stdout.trimEnd().split("\n");
  const head = lines.find(line => line.startsWith("# branch.oid "))?.slice("# branch.oid ".length);
  if (!head || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) || (commit && head !== commit)) return { status: "moved" };
  if (lines.some((line) => !line.startsWith("# "))) return { status: "dirty" };
  const { stdout: tree } = await git(path, ["rev-parse", "--verify", `${head}^{tree}`]);
  return { status: "clean", tree: tree.trim() };
}

async function hasSubmodules(path: string) {
  const { stdout } = await git(path, ["rev-parse", "--show-toplevel"]);
  return access(join(stdout.trim(), ".gitmodules")).then(() => true, () => false);
}

async function containsTree(path: string, tree: string, signal?: AbortSignal): Promise<boolean> {
  const child = spawn("git", [...flags, "log", "--format=%H %T", "HEAD"], {
    ...options(path), signal, stdio: ["ignore", "pipe", "ignore"],
  });
  const finished = once(child, "close").catch(() => [null]);
  const lines = createInterface({ input: child.stdout });
  try {
    for await (const line of lines) if (line.split(" ")[1] === tree) return true;
    const [code] = await finished;
    if (code !== 0) throw new Error("Could not read the maker's Git history.");
    return false;
  } finally {
    lines.close();
    if (child.exitCode === null) child.kill();
    await finished;
  }
}

export async function makerHistory(path: string, commit: string, checkerPath?: string, tree?: string, signal?: AbortSignal):
  Promise<"ancestor" | "not-ancestor" | "same-checkout" | "unreadable"> {
  let readable = true;
  try {
    if (checkerPath && await realpath(path) === await realpath(checkerPath)) return "same-checkout";
    await git(path, ["merge-base", "--is-ancestor", commit, "HEAD"]);
    return "ancestor";
  } catch (error) {
    const { code, stderr = "" } = error as GitError;
    const absent = /not a valid (?:commit|object) name/i.test(stderr);
    if (!absent && code !== 1) readable = false;
    if (!absent) {
      try {
        const { stdout } = await git(path, ["log", "-g", "--format=%H", "HEAD"]);
        if (stdout.split("\n").includes(commit)) return "ancestor";
      } catch (reflog) {
        if (!unsupported(reflog)) readable = false;
      }
    }
  }
  if (!tree) return readable ? "not-ancestor" : "unreadable";
  try {
    const { stdout } = await git(path, ["rev-parse", "--verify", "HEAD^{tree}"]);
    return stdout.trim() === tree || await containsTree(path, tree, signal) ? "ancestor" : "not-ancestor";
  } catch { return "unreadable"; }
}
