import assert from "node:assert/strict";
import { statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { assertLabAbsent, installedTavern, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { bb, list } = scratch;
const tavernBefore = installedTavern(await list());
await assertLabAbsent(scratch);
const tavernState = tavernBefore ? "tavern@0.4.0 running" : "Tavern absent on this scratch server";
const lines = [
  "# Live test: Tavern Lab startup and removal",
  "",
  `Run: ${new Date().toISOString()} (BB ${await bb("--version")})`,
  "",
  `- Before install: \`${tavernState}\`; no lab or lab data directory.`,
];

const labDir = stageLab(scratch.root);
try {
  await bb("plugin", "install", labDir, "--yes");
  const during = await list();
  assert.deepEqual(installedTavern(during), tavernBefore);
  const lab = during.find(({ id }) => id === labId);
  assert(lab?.enabled && lab.status === "running", `The lab did not load: ${lab?.statusDetail ?? lab?.status ?? "not installed"}`);
  assert.equal(lab.version, "0.5.0-dev");
  assert.equal(lab.source, `path:${labDir}`);
  lines.push(`- Installed by local path: \`tavern-lab@0.5.0-dev running\`; ${tavernState}.`);
  lines.push(`- Local path id: the folder is named \`${basename(labDir)}\`, but BB used the manifest package name \`bb-plugin-tavern-lab\` minus \`bb-plugin-\` to register \`${lab.id}\`.`);

  const status = JSON.parse(await bb("plugin", "rpc", "call", labId, "status", "--json"));
  assert.deepEqual(status, { pluginId: labId, ready: true });
  lines.push(`- Status RPC: \`${JSON.stringify(status)}\`.`);

  const storage = statSync(join(scratch.labDataDir, "data.db"));
  assert(storage.isFile() && storage.size > 0, "The lab's database was not created");
  lines.push("- Found a nonempty `<dataDir>/plugins/tavern-lab/data.db` in the lab's own storage.");
} finally {
  await removeLab(scratch, labDir);
  assert.deepEqual(installedTavern(await list()), tavernBefore);
  lines.push(`- After removal: no lab, stage or lab data directory; \`${tavernState}\` was unchanged.`);
}

const report = lines.join("\n") + "\n";
writeFileSync(join(liveDir, "results", "lab-load-isolated.md"), report);
console.log(report);
