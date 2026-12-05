import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SetupStatus } from "../../src/core/setup-rpc.ts";
import type { SettingsPreview } from "../../src/core/settings.ts";
import { liveDir, requireScratch } from "./support.ts";
import { calls, until } from "./ui/world.ts";

const scratch = await requireScratch({ sandboxed: true });
const { root, bb } = scratch;
const { rpc, tell } = calls(scratch);
const bin = join(root, "bin");
const agent = join(root, "home", ".pi", "agent");
const stage = join(root, "tavern");
const plugin = join(liveDir, "../..");
const cli = execFileSync("/usr/bin/which", ["bb"], { encoding: "utf8" }).trim();
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const file = join(root, "fixture-settings.toml");
const probeLog = join(root, "forge-probes.log");
const toml = `[quests]
houseRules = "Use my notes tool before handing off."
[approvals]
alwaysAsk = "production, credential, send"
[[forges.profiles]]
id = "fixture"
kind = "command"
program = "forge-example"
sends = ["change comment"]
remotes = ["example.com/team/*"]
`;

if (!process.argv.includes("--reuse-installed")) {
  assert(!(await scratch.list()).some(row => row.id === "tavern"), "Use a fresh scratch server.");
  mkdirSync(stage);
  for (const path of ["server.ts", "host.ts", "app.tsx", "package.json", "icons", "src", "adapters", "skills", "node_modules"]) {
    cpSync(join(plugin, path), join(stage, path), { recursive: true });
  }
  await bb("plugin", "build", stage);
  await bb("plugin", "install", stage, "--yes");
}
assert.equal((await scratch.list()).find(row => row.id === "tavern")?.status, "running");
mkdirSync(join(agent, "extensions"), { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(agent, "extensions", "scripted-provider.ts"));
writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "tavern-fixture", defaultModel: "scripted" }));
writeFileSync(file, toml, { mode: 0o600, flag: "wx" });
const shell = (name: string, body: string) =>
  writeFileSync(join(bin, name), "#!/bin/sh\nset -eu\n" + body + "\n", { flag: "wx", mode: 0o700 });
shell("bb", `exec ${quote(cli)} "$@"`);
shell("pi", `export BB_SERVER_URL=${quote(scratch.url)} BB_DATA_DIR=${quote(join(root, "data"))}
export PATH=${quote(bin)}:"$PATH" FIXTURE_SETUP=${quote(file)}
exec ${quote(pi)} "$@"`);
shell("gh", `printf '%s\\n' "$*" >> ${quote(probeLog)}
case "$*" in
  --version) echo "gh version fixture";;
  'auth status') echo github.com;;
  *) exit 31;;
esac`);
shell("glab", "exit 127");
shell("forge-example", "exit 32");

const status = () => rpc<SetupStatus>("setup.status", {});
const setting = async (key: string) => JSON.parse(await bb("tavern", "settings", "get", key));
assert.equal((await status()).state, "not-started");
assert.match(await bb("tavern", "status"), /Tavern is using its defaults/);
assert.equal((await rpc<SetupStatus>("setup.notNow", {})).state, "not-now");
assert.doesNotMatch(await bb("tavern", "status"), /Tavern is using its defaults/);
assert.equal((await status()).threadId, null);
const model = "tavern-fixture/scripted";
const projects = JSON.parse(await bb("project", "list", "--include-personal", "--json")) as { id: string; kind: string }[];
const personal = projects.find(project => project.kind === "personal");
assert(personal, "Scratch BB has no Personal project.");
// Seed BB's remembered default explicitly, so no catalog startup or credentials are needed in the sandbox.
const seed = await fetch(`${scratch.url}/api/v1/threads`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ projectId: personal.id, origin: "app", providerId: "pi", model, visibility: "hidden",
    permissionMode: "full", environment: { type: "project-default" }, input: [{ type: "text", text: "Fixture default model" }] }),
});
if (!seed.ok) throw new Error(`Could not set the scratch default: ${await seed.text()}`);
const seedId = (await seed.json() as { id: string }).id;
await bb("thread", "archive", seedId);
const start = () => rpc<{ threadId: string }>("setup.start", {});
const [{ threadId }, duplicate] = await Promise.all([start(), start()]);
assert.equal(duplicate.threadId, threadId);
assert.equal((await status()).state, "in-progress");
const messages = () => bb("thread", "messages", threadId, "--json", "--all");
try {
  await until("the agent's TOML preview", messages, output => output.includes("Fixture reviewed the preview."));
} catch (error) {
  console.error((await messages()).slice(-6500));
  throw error;
}
const { thread } = JSON.parse(await bb("thread", "show", threadId, "--json"));
assert.equal(thread.providerId, "pi");
assert.equal(thread.visibility, "visible");
assert.equal(thread.projectId, personal.id);
using db = new DatabaseSync(join(root, "data", "plugins", "tavern", "data.db"), { readOnly: true });
assert.equal(db.prepare("SELECT count(*) AS count FROM setup_threads").get()?.count, 1);
assert.equal(await setting("houseRules"), "");
assert.equal(await setting("alwaysAsk"), "production, credential");
assert.equal(db.prepare("SELECT count(*) AS count FROM settings_pending").get()?.count, 0);
await tell(threadId, "not yet");
await until("the agent waits", messages, output => output.includes("Fixture turn complete."));
assert.equal(db.prepare("SELECT count(*) AS count FROM settings_pending").get()?.count, 0);
assert.equal((await status()).state, "in-progress");
await tell(threadId, "yes");
const pending = await until("the trust card", () => rpc<{ id: string; version: number; changes: SettingsPreview["changed"] }[]>(
  "settings.pending", { threadId }), rows => rows.length === 1);
assert.equal((await status()).state, "in-progress");
assert.equal(await setting("houseRules"), "");
assert.equal(await setting("alwaysAsk"), "production, credential");
const { id, version, changes } = pending[0];
await rpc("settings.answer", { id, version, answer: { action: "approve" } });
assert.equal((await status()).state, "done");
assert.doesNotMatch(await bb("tavern", "status"), /Tavern is using its defaults/);
for (const { key, after } of changes) assert.deepEqual(await setting(key), after);
assert.equal((await start()).threadId, threadId);
assert.equal((await status()).state, "done");
assert.equal(existsSync(probeLog), true);
assert.deepEqual(readFileSync(probeLog, "utf8").trim().split("\n"), ["--version", "auth status"]);
writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 127\n");
const noCli = JSON.parse(await bb("tavern", "setup", "discover")).forges;
assert(noCli.every(({ installed }: { installed: boolean | string }) => installed !== true));
assert.equal((await status()).method, "confirmation");
await bb("thread", "archive", threadId);
console.log("PASS: one visible setup thread, file preview before typed approval, trust batch after card, setup done, safe forge probes, no-CLI discovery, and Not now.");
