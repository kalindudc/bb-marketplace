import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function checkCheckout(path: string, commit: string): Promise<"clean" | "dirty" | "moved"> {
  const { stdout } = await run("git", [
    "--no-optional-locks", "status", "--porcelain=v2", "--branch", "--untracked-files=all", "--ignore-submodules=none",
  ], { cwd: path });
  const lines = stdout.trimEnd().split("\n");
  if (!lines.includes(`# branch.oid ${commit}`)) return "moved";
  return lines.some((line) => !line.startsWith("# ")) ? "dirty" : "clean";
}
