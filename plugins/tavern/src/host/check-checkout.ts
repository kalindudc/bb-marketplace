import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const git = (cwd: string, args: string[]) => run("git", [
  "-c", "core.fsmonitor=false", "-c", "core.attributesFile=/dev/null", "--no-optional-locks", ...args,
], { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", LC_ALL: "C" } });

export async function checkCheckout(path: string, commit: string): Promise<"clean" | "dirty" | "moved"> {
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
  if (!lines.includes(`# branch.oid ${commit}`)) return "moved";
  return lines.some((line) => !line.startsWith("# ")) ? "dirty" : "clean";
}

export async function makerHistory(path: string, commit: string, checkerPath?: string):
  Promise<"ancestor" | "not-ancestor" | "same-checkout" | "unreadable"> {
  try {
    if (checkerPath && await realpath(path) === await realpath(checkerPath)) return "same-checkout";
    await git(path, ["merge-base", "--is-ancestor", commit, "HEAD"]);
    return "ancestor";
  } catch (error) {
    // A separate clone may not have the named object at all.
    if ((error as { stderr?: string }).stderr?.trim() === `fatal: Not a valid commit name ${commit}`) return "not-ancestor";
    if ((error as { code?: unknown }).code === 1) {
      try {
        const { stdout } = await git(path, ["log", "-g", "--format=%H", "HEAD"]);
        return stdout.split("\n").includes(commit) ? "ancestor" : "not-ancestor";
      } catch { return "unreadable"; }
    }
    return "unreadable";
  }
}
