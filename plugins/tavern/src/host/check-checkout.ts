import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const flags = ["-c", "core.fsmonitor=false", "-c", "core.attributesFile=/dev/null", "--no-optional-locks", "--no-replace-objects"];
const options = (cwd: string) => ({ cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", LC_ALL: "C" } });
const git = (cwd: string, args: string[]) => run("git", [...flags, ...args], options(cwd));

export async function checkoutInfo(path: string) {
  const [head, origin] = await Promise.all([
    git(path, ["rev-parse", "--verify", "HEAD"]).then(result => result.stdout.trim(), () => null),
    git(path, ["config", "--get", "remote.origin.url"]).then(result => result.stdout.trim(), () => null),
  ]);
  return { head, origin };
}

type Checkout = { status: "clean"; tree: string } | { status: "dirty" } | { status: "moved" };

export async function checkCheckout(path: string, commit?: string): Promise<Checkout> {
  let filters: string[] = [];
  try {
    // Tracked and repo-local attributes still apply with global attributes disabled.
    const config = await git(path, ["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"]);
    filters = [...new Set(config.stdout.split("\0").filter(Boolean))]
      .flatMap((key) => ["-c", `${key}=${key.endsWith(".required") ? "false" : ""}`]);
  } catch (error) {
    if ((error as { code?: unknown }).code !== 1 || (error as { stderr?: string }).stderr) throw error;
  }
  const { stdout } = await git(path, [...filters, "status", "--porcelain=v2", "--branch", "--no-renames",
    "--untracked-files=all", "--ignore-submodules=none"]);
  const lines = stdout.trimEnd().split("\n");
  const head = lines.find(line => line.startsWith("# branch.oid "))?.slice("# branch.oid ".length);
  if (!head || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) || (commit && head !== commit)) return { status: "moved" };
  if (lines.some((line) => !line.startsWith("# "))) return { status: "dirty" };
  const { stdout: tree } = await git(path, ["rev-parse", "--verify", `${head}^{tree}`]);
  return { status: "clean", tree: tree.trim() };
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
  try {
    if (checkerPath && await realpath(path) === await realpath(checkerPath)) return "same-checkout";
    await git(path, ["merge-base", "--is-ancestor", commit, "HEAD"]);
    return "ancestor";
  } catch (error) {
    const absent = (error as { stderr?: string }).stderr?.trim() === `fatal: Not a valid commit name ${commit}`;
    if (!absent && (error as { code?: unknown }).code !== 1) return "unreadable";
    try {
      if (!absent) {
        const { stdout } = await git(path, ["log", "-g", "--format=%H", "HEAD"]);
        if (stdout.split("\n").includes(commit)) return "ancestor";
      }
      return tree && await containsTree(path, tree, signal) ? "ancestor" : "not-ancestor";
    } catch { return "unreadable"; }
  }
}
