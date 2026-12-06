// Builds plugins the way `bb plugin install git:...` does: only the files a clone holds, production
// dependencies only, then `bb plugin build`. bb provides the SDK's root entry to server and host
// bundles but not to the app bundle, so a frontend import of a dev dependency passes every `npm ci`
// build and fails every git install.
//
// Usage: node scripts/git-install-build.mjs [plugin ids...]  (no ids: every plugin)
// BB_PLUGIN_BUILD_CLI names the bb binary; it defaults to `bb` on PATH.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The same steps as bb's installGitDependencies.
const RC_FILES = [".npmrc", ".yarnrc", ".yarnrc.yml"];
export const INSTALL_ARGS = ["install", "--ignore-scripts", "--omit=dev", "--omit=optional", "--no-audit", "--no-fund"];

export function declaresInstalledDependencies(manifest) {
  if (typeof manifest !== "object" || manifest === null) return true;
  return ["dependencies", "peerDependencies"].some(field => {
    const value = manifest[field];
    if (value === undefined) return false;
    if (typeof value !== "object" || value === null) return true;
    return Object.keys(value).length > 0;
  });
}

export function stagePlugin(repo, pluginDir, target) {
  const listed = execFileSync("git", ["-C", repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", relative(repo, pluginDir)],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  for (const path of listed.split("\0").filter(Boolean)) {
    const source = join(repo, path);
    if (!lstatSync(source, { throwIfNoEntry: false })) continue;
    const destination = join(target, relative(pluginDir, source));
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(source, destination, { verbatimSymlinks: true });
  }
  for (const name of RC_FILES) rmSync(join(target, name), { force: true });
}

const runCommand = (command, args) => {
  const { status, stdout, stderr, error } = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: error ? null : status, output: error ? String(error) : `${stdout}${stderr}` };
};

export function buildLikeGitInstall({ repo, pluginDir, bb, run = runCommand }) {
  const target = mkdtempSync(join(tmpdir(), "git-install-build-"));
  try {
    stagePlugin(repo, pluginDir, target);
    let manifest;
    try { manifest = JSON.parse(readFileSync(join(target, "package.json"), "utf8")); } catch { manifest = null; }
    if (declaresInstalledDependencies(manifest)) {
      const install = run("npm", [...INSTALL_ARGS, "--prefix", target]);
      if (install.status !== 0) return { ok: false, step: "npm install --omit=dev", output: install.output };
    }
    const build = run(bb, ["plugin", "build", target]);
    if (build.status !== 0) return { ok: false, step: "bb plugin build", output: build.output };
    return { ok: true };
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
}

function main() {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const plugins = join(repo, "plugins");
  const known = readdirSync(plugins, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(plugins, entry.name, "package.json"))).map(entry => entry.name).sort();
  const ids = process.argv.slice(2);
  for (const id of ids) if (!known.includes(id)) throw new Error(`Unknown plugin: ${JSON.stringify(id)}`);
  const bb = process.env.BB_PLUGIN_BUILD_CLI || "bb";
  let failed = 0;
  for (const id of ids.length ? ids : known) {
    const result = buildLikeGitInstall({ repo, pluginDir: join(plugins, id), bb });
    if (result.ok) {
      console.log(`ok ${id}`);
      continue;
    }
    failed += 1;
    console.log(`FAILED ${id}: ${result.step}\n${result.output.trimEnd()}\n`);
    if (process.env.GITHUB_ACTIONS === "true") {
      console.log(`::error title=${id} fails a git install::${result.step} failed with production dependencies only. A frontend import needs a runtime dependency, or a type-only import (see the log).`);
    }
  }
  if (failed) {
    console.log(`${failed} plugin(s) would fail \`bb plugin install git:...\`. bb builds a git install with production dependencies only.`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
