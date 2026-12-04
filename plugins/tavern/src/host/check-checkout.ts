import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const git = (cwd: string, args: string[]) => run("git", ["-c", "core.fsmonitor=false", "--no-optional-locks", ...args], {
  cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
});

export async function checkCheckout(path: string, commit: string): Promise<"clean" | "dirty" | "moved"> {
  const { stdout } = await git(path, ["status", "--porcelain=v2", "--branch", "--untracked-files=all", "--ignore-submodules=none"]);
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
    if ((error as { code?: unknown }).code === 1 ||
        (error as { stderr?: string }).stderr?.trim() === `fatal: Not a valid commit name ${commit}`) return "not-ancestor";
    return "unreadable";
  }
}
