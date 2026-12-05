import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { TAVERN, TAVERN_LAB } from "../../src/plugin-id.ts";

const exec = promisify(execFile);
export const labId = TAVERN_LAB.pluginId;
export const liveDir = import.meta.dirname;
const pluginDir = join(liveDir, "../..");

type PluginRow = {
  id: string;
  version: string;
  enabled: boolean;
  status: string;
  source: string;
  rootDir: string;
  statusDetail?: string;
};

export async function requireScratch({ sandboxed = false } = {}) {
  const url = process.env.BB_SERVER_URL;
  const rootArg = process.env.TAVERN_LIVE_ROOT;
  assert(url && /^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/.test(url) && new URL(url).port !== "38886",
    "Live tests require BB_SERVER_URL on an isolated local non-default port");
  assert(rootArg, "Live tests require TAVERN_LIVE_ROOT from the scratch launcher");
  const root = realpathSync(rootArg);
  assert(/^\/(?:private\/)?tmp\/tavern-bb\.[a-zA-Z0-9]+$/.test(root), "Invalid scratch bb root");
  const [port, daemon] = readFileSync(join(root, "ports"), "utf8").trim().split(" ");
  assert.equal(new URL(url).port, port, "BB_SERVER_URL does not match the scratch server port");
  assert.equal(process.env.BB_HOST_DAEMON_PORT, daemon, "BB_HOST_DAEMON_PORT does not match the scratch daemon port");
  const dataDir = join(root, "data");
  const env = {
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    TMPDIR: join(root, "tmp"),
    BB_DATA_DIR: dataDir,
    BB_SERVER_URL: url,
    BB_HOST_DAEMON_PORT: process.env.BB_HOST_DAEMON_PORT,
  };
  const launcher = sandboxed ? (await exec("/usr/bin/which", ["bb"])).stdout.trim() : "bb";
  if (sandboxed) {
    assert(existsSync(join(root, "bin/security")), "The scratch keychain shim is missing.");
    env.PATH = [join(root, "bin"), join(process.execPath, ".."), "/usr/bin:/bin:/usr/sbin:/sbin"].join(":");
  }
  const call = async (args: string[], senderThreadId?: string): Promise<string> =>
    (await exec(sandboxed ? "/usr/bin/sandbox-exec" : launcher,
      sandboxed ? ["-f", join(root, "isolation.sb"), launcher, ...args] : args,
      { env: senderThreadId ? { ...env, BB_THREAD_ID: senderThreadId } : env, cwd: root, timeout: 20_000 })).stdout.trim();
  const bb = (...args: string[]) => call(args);
  assert.equal(JSON.parse(await bb("status", "--json")).dataDir, dataDir,
    "BB_SERVER_URL does not own the scratch data directory");
  const list = async (): Promise<PluginRow[]> => JSON.parse(await bb("plugin", "list", "--json")).plugins;
  return { root, url, bb, call, list, labDataDir: join(dataDir, "plugins", labId) };
}
export type Scratch = Awaited<ReturnType<typeof requireScratch>>;

export function installedTavern(plugins: PluginRow[]) {
  const tavern = plugins.find(({ id }) => id === TAVERN.pluginId);
  if (!tavern) return null;
  const { id, version, enabled, status, source, rootDir } = tavern;
  assert.equal(version, "0.4.0");
  assert.equal(enabled, true);
  assert.equal(status, "running");
  return { id, version, enabled, status, source, rootDir };
}

export function stageLab(root: string, projectId?: string, probe: "provenance" | "delivery" | "placement" = "provenance"): string {
  const staging = mkdtempSync(join(root, "stage-"));
  const labDir = join(staging, "lab");
  try {
    // BB's loader refuses imports outside the installed package root.
    mkdirSync(join(labDir, "test/live"), { recursive: true });
    for (const file of ["server.ts", "host.ts", "app.tsx", "src", "adapters", "skills", "test/live/lab"]) {
      cpSync(join(pluginDir, file), join(labDir, file), { recursive: true });
    }
    for (const pkg of ["zod", "smol-toml", "@get-bb/plugin-sdk", "@tanstack", "cross-spawn", "which", "isexe",
      "path-key", "shebang-command", "shebang-regex", "smol-toml"]) {
      const path = join("node_modules", pkg);
      cpSync(join(pluginDir, path), join(labDir, path), { recursive: true });
    }
    cpSync(join(liveDir, "lab/package.json"), join(labDir, "package.json"));
    if (projectId !== undefined) {
      writeFileSync(join(labDir, "test/live/lab/probe-config.ts"),
        `export const probeProjectId = ${probe === "provenance" ? JSON.stringify(projectId) : "null"};\n` +
        `export const deliveryProjectId = ${probe === "delivery" ? JSON.stringify(projectId) : "null"};\n` +
        `export const placementProjectId = ${probe === "placement" ? JSON.stringify(projectId) : "null"};\n`);
    }
    return labDir;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function assertLabAbsent(scratch: Scratch) {
  assert(!(await scratch.list()).some(({ id }) => id === labId), "The lab must not already be installed");
  assert(!existsSync(scratch.labDataDir), "The lab data directory must not already exist");
}

export async function removeLab(scratch: Scratch, labDir: string) {
  const plugins = await scratch.list();
  const lab = plugins.find(({ id }) => id === labId);
  if (lab) {
    assert.equal(lab.source, `path:${labDir}`, "Refusing to remove a lab not owned by this run");
    assert.equal(await scratch.bb("plugin", "remove", labId), `Removed ${labId}.`);
  }
  rmSync(join(labDir, ".."), { recursive: true, force: true });
  rmSync(scratch.labDataDir, { recursive: true, force: true });
  await assertLabAbsent(scratch);
}
