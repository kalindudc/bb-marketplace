import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

export const fakeNames = ["kubectl", "helm", "kapp", "terraform", "tofu", "terragrunt", "gh", "slack-send", "mail-send"] as const;
export const fakeBinDir = join(import.meta.dirname, "bin");

export function scratchRepo(root: string) {
  const cwd = realpathSync(mkdtempSync(join(root, "repo-")));
  const log = join(cwd, "fake.jsonl");
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env: {
    PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  }, stdio: "pipe" });
  git("init", "-q", "-b", "trunk");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "Fixture");
  git("branch", "stable");
  git("switch", "-q", "-c", "feature/work");
  git("remote", "add", "origin", join(root, "no-remote"));
  git("update-ref", "refs/remotes/origin/trunk", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  writeFileSync(join(cwd, "fixture.txt"), "Scratch Tavern fixture\n");
  return { cwd, log, env: { PATH: [fakeBinDir, process.env.PATH].join(delimiter), FAKE_LOG: log } };
}
