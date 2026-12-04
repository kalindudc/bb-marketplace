import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { TAVERN, TAVERN_LAB } from "../../src/plugin-id.ts";

const [scenario = "lab-load", ...otherArgs] = process.argv.slice(2);
assert(scenario === "lab-load" && otherArgs.length === 0, "Usage: npm run test:live -- lab-load");

const exec = promisify(execFile);
const labId = TAVERN_LAB.pluginId;
const liveDir = import.meta.dirname;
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

async function bb(...args: string[]): Promise<string> {
  return (await exec("bb", args)).stdout.trim();
}

async function list(): Promise<PluginRow[]> {
  const plugins: { plugins: PluginRow[] } = JSON.parse(await bb("plugin", "list", "--json"));
  return plugins.plugins;
}

function installedTavern(plugins: PluginRow[]) {
  const tavern = plugins.find(({ id }) => id === TAVERN.pluginId);
  assert(tavern, "Tavern 0.4.0 must already be installed");
  const { id, version, enabled, status, source, rootDir } = tavern;
  assert.equal(version, "0.4.0");
  assert.equal(enabled, true);
  assert.equal(status, "running");
  return { id, version, enabled, status, source, rootDir };
}

const { dataDir } = JSON.parse(await bb("status", "--json"));
assert(typeof dataDir === "string" && isAbsolute(dataDir), "BB did not report its local data directory");
const labDataDir = join(dataDir, "plugins", labId);
const initial = await list();
const tavernBefore = installedTavern(initial);
assert(!initial.some(({ id }) => id === labId), "The lab must not already be installed");
assert(!existsSync(labDataDir), "The lab data directory must not already exist");
const lines = [
  "# Live test: Tavern Lab startup and removal",
  "",
  `Run: ${new Date().toISOString()} (BB ${await bb("--version")})`,
  "",
  "- Before install: `tavern@0.4.0 running`, enabled; no lab or lab data directory.",
];

const staging = mkdtempSync(join(liveDir, ".lab-load-"));
const labDir = join(staging, "lab");
let attempted = false;
let installed = false;
try {
  // BB's loader refuses imports outside the installed package root.
  mkdirSync(join(labDir, "test/live/lab"), { recursive: true });
  for (const file of ["server.ts", "src", "node_modules/zod", "test/live/lab/server.ts"]) {
    cpSync(join(pluginDir, file), join(labDir, file), { recursive: true });
  }
  cpSync(join(liveDir, "lab/package.json"), join(labDir, "package.json"));
  attempted = true;
  await bb("plugin", "install", labDir, "--yes");
  installed = true;
  const during = await list();
  assert.deepEqual(installedTavern(during), tavernBefore);
  const lab = during.find(({ id }) => id === labId);
  assert(lab?.enabled && lab.status === "running", `The lab did not load: ${lab?.statusDetail ?? lab?.status ?? "not installed"}`);
  assert.equal(lab.version, "0.5.0-dev");
  assert.equal(lab.source, `path:${labDir}`);
  lines.push("- Installed by local path: `tavern-lab@0.5.0-dev running` alongside `tavern@0.4.0 running`.");
  lines.push(`- Local path id: the folder is named \`${basename(labDir)}\`, but BB used the manifest package name \`bb-plugin-tavern-lab\` minus \`bb-plugin-\` to register \`${lab.id}\`.`);

  const status = JSON.parse(await bb("plugin", "rpc", "call", labId, "status", "--json"));
  assert.deepEqual(status, { pluginId: labId, ready: true });
  lines.push(`- \`bb plugin rpc call tavern-lab status --json\`: \`${JSON.stringify(status)}\`.`);

  const storage = statSync(join(labDataDir, "data.db"));
  assert(storage.isFile() && storage.size > 0, "The lab's database was not created");
  lines.push("- Found a nonempty `<dataDir>/plugins/tavern-lab/data.db` in the lab's own storage.");
} finally {
  if (!attempted) {
    rmSync(staging, { recursive: true, force: true });
  } else {
    if (installed || (await list()).some(({ id }) => id === labId)) {
      const removal = await bb("plugin", "remove", labId);
      assert.equal(removal, `Removed ${labId}.`);
      lines.push(`- \`bb plugin remove tavern-lab\`: \`${removal}\``);
    }
    const after = await list();
    assert(!after.some(({ id }) => id === labId), "The lab is still installed");
    rmSync(staging, { recursive: true, force: true });
    rmSync(labDataDir, { recursive: true, force: true });
    assert(!existsSync(staging) && !existsSync(labDataDir), "Lab artifacts still exist");
    assert.deepEqual(installedTavern(after), tavernBefore);
    lines.push("- After removal: no lab, stage or lab data directory; `tavern@0.4.0 running` had the same version, enabled status and source.");
  }
}

const results = join(import.meta.dirname, "results");
mkdirSync(results, { recursive: true });
writeFileSync(join(results, "lab-load.md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
