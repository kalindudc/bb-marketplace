import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkCheckout, checkoutInfo, makerHistory } from "../../src/host/check-checkout.ts";
import { scratchRepo } from "../fixtures/scratch.ts";

// A git that ignores -c config with a warning and lacks config --name-only, status --ignore-submodules and log -g,
// like some emulated checkouts on remote machines.
const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const limitedGit = `#!/bin/sh
out=""
command=""
while [ "$#" -gt 0 ]; do
  if [ -z "$command" ] && [ "$1" = -c ]; then echo "git: warning: ignoring -c $2" >&2; shift 2; continue; fi
  case "$1" in -*) ;; *) command=$1 ;; esac
  case "$1" in
    --name-only) echo "git: config --name-only is not implemented" >&2; exit 128 ;;
    --ignore-submodules=*) echo "git: unknown status option $1" >&2; exit 129 ;;
    -g) echo "git: unknown log option -g" >&2; exit 129 ;;
  esac
  out="$out $(printf '%s' "$1" | sed "s/'/'\\\\\\\\''/g; s/^/'/; s/$/'/")"
  shift
done
eval "exec ${JSON.stringify(realGit)} $out"
`;

let root = "";
const path = process.env.PATH ?? "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "tavern-git-compat-")); });
function useLimitedGit() {
  const bin = join(root, "bin");
  execFileSync("mkdir", [bin]);
  writeFileSync(join(bin, "git"), limitedGit);
  chmodSync(join(bin, "git"), 0o755);
  process.env.PATH = [bin, path].join(delimiter);
}
afterEach(() => {
  process.env.PATH = path;
  rmSync(root, { recursive: true, force: true });
});

const run = (cwd: string, ...args: string[]) => execFileSync(realGit, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com",
  "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();

it("checks a clean checkout and a re-committed maker tree with a git that lacks some options", async () => {
  const { cwd } = scratchRepo(root);
  run(cwd, "config", "filter.lfs.clean", "false");
  run(cwd, "config", "filter.lfs.required", "true");
  run(cwd, "add", "fixture.txt");
  run(cwd, "commit", "-q", "-m", "Work");
  const commit = run(cwd, "rev-parse", "HEAD");
  const tree = run(cwd, "rev-parse", "HEAD^{tree}");
  useLimitedGit();
  expect(await checkCheckout(cwd, commit)).toEqual({ status: "clean", tree });
  writeFileSync(join(cwd, "untracked"), "x");
  expect(await checkCheckout(cwd, commit)).toEqual({ status: "dirty" });
  rmSync(join(cwd, "untracked"));

  const maker = join(root, "maker");
  run(cwd, "worktree", "add", "-q", "--detach", maker, "HEAD~1");
  execFileSync("cp", [join(cwd, "fixture.txt"), join(maker, "fixture.txt")]);
  run(maker, "add", "fixture.txt");
  run(maker, "commit", "-q", "-m", "Same tree, new commit");
  const other = run(maker, "rev-parse", "HEAD");
  expect(other).not.toBe(commit);
  expect(await makerHistory(maker, commit, cwd, tree)).toBe("ancestor");
  expect(await makerHistory(maker, "1".repeat(40), cwd, "2".repeat(40))).toBe("not-ancestor");
  expect(await makerHistory(maker, "1".repeat(40), cwd)).toBe("not-ancestor");
  expect(await makerHistory(cwd, commit, cwd, tree)).toBe("same-checkout");
});

it("finds the replacement of a checked local commit without treating an unrelated branch as its replacement", async () => {
  const { cwd } = scratchRepo(root);
  const base = run(cwd, "rev-parse", "HEAD");
  run(cwd, "checkout", "-qb", "work");
  run(cwd, "commit", "--allow-empty", "-qm", "Checked work");
  const checked = run(cwd, "rev-parse", "HEAD");
  expect((await checkoutInfo(cwd, checked)).head).toBe(checked);
  run(cwd, "commit", "--amend", "--allow-empty", "-qm", "Replacement");
  expect((await checkoutInfo(cwd, checked)).head).toBe(run(cwd, "rev-parse", "HEAD"));
  const revised = run(cwd, "rev-parse", "HEAD");
  run(cwd, "commit", "--allow-empty", "-qm", "Follow-up");
  expect((await checkoutInfo(cwd, revised)).head).toBe(run(cwd, "rev-parse", "HEAD"));
  run(cwd, "checkout", "-qb", "other-work", base);
  run(cwd, "commit", "--allow-empty", "-qm", "Unrelated work");
  expect((await checkoutInfo(cwd, checked)).head).toBeNull();
});

it("still refuses to drop the submodule option when the checkout has submodules", async () => {
  const { cwd } = scratchRepo(root);
  writeFileSync(join(cwd, ".gitmodules"), "[submodule \"x\"]\n\tpath = x\n\turl = ./x\n");
  run(cwd, "add", "fixture.txt", ".gitmodules");
  run(cwd, "commit", "-q", "-m", "Work");
  useLimitedGit();
  await expect(checkCheckout(cwd)).rejects.toMatchObject({ code: 129 });
});
