import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SetupStatus } from "../../src/core/setup-rpc.ts";
import type { AskView } from "../../src/core/ask.ts";
import type { SettingsPreview } from "../../src/core/settings.ts";
import { liveDir, requireScratch } from "./support.ts";
import { calls, until } from "./ui/world.ts";

const scratch = await requireScratch({ sandboxed: true });
const { root, bb } = scratch;
const { rpc } = calls(scratch);
const bin = join(root, "bin");
const agent = join(root, "home", ".pi", "agent");
const stage = join(root, "tavern");
const plugin = join(liveDir, "../..");
const cli = execFileSync("/usr/bin/which", ["bb"], { encoding: "utf8" }).trim();
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const file = join(root, "fixture-settings.toml");
const keepFile = join(root, "fixture-keep.json"), batchFile = join(root, "fixture-batch.json");
const rerun = process.argv.includes("--rerun");
const oldRules = "Keep the handbook handy.";
const probeLog = join(root, "forge-probes.log");
const toml = `[quests]
houseRules = "Use my notes tool before handing off."
`;

if (!process.argv.includes("--reuse-installed")) {
  assert(!(await scratch.list()).some(row => row.id === "tavern"), "Use a fresh scratch server.");
  mkdirSync(stage);
  for (const path of ["server.ts", "host.ts", "app.tsx", "package.json", "icons", "src", "adapters", "skills", "node_modules"]) {
    cpSync(realpathSync(join(plugin, path)), join(stage, path), { recursive: true });
  }
  await bb("plugin", "build", stage);
  await bb("plugin", "install", stage, "--yes");
}
assert.equal((await scratch.list()).find(row => row.id === "tavern")?.status, "running");
mkdirSync(join(agent, "extensions"), { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(agent, "extensions", "scripted-provider.ts"));
writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "tavern-fixture", defaultModel: "scripted" }));
writeFileSync(file, toml, { mode: 0o600, flag: "wx" });
writeFileSync(keepFile, JSON.stringify({ question: "Keep your current setup?", why: "The current settings already work.",
  meanwhile: "The existing settings stay in effect.", recommendation: 1,
  options: [{ label: "Keep all", detail: "Go straight to the read-back checks." },
    { label: "Review some", detail: "Choose which part to revisit." }],
}), { mode: 0o600 });
writeFileSync(batchFile, JSON.stringify({ questions: [{ header: "House rules", question: "What should the house rules say?", recommendation: 1,
  options: [{ label: "Replace the house rules", detail: "Use the notes tool before handing off." }],
}] }), { mode: 0o600 });
const shell = (name: string, body: string) =>
  writeFileSync(join(bin, name), "#!/bin/sh\nset -eu\n" + body + "\n", { flag: "wx", mode: 0o700 });
shell("bb", `exec ${quote(cli)} "$@"`);
shell("pi", `export BB_SERVER_URL=${quote(scratch.url)} BB_DATA_DIR=${quote(join(root, "data"))}
export PATH=${quote(bin)}:"$PATH" FIXTURE_SETUP=${quote(file)} FIXTURE_PROJECT=${quote("proj_fixture")}
export FIXTURE_SETUP_KEEP=${quote(keepFile)} FIXTURE_SETUP_BATCH=${quote(batchFile)}
exec ${quote(pi)} "$@"`);
shell("gh", `printf '%s\\n' "$*" >> ${quote(probeLog)}
case "$*" in
  'auth status') printf '%s\\n' github.com '  Logged in to github.com account fixture' '  Token: secret-fixture';;
  'pr view https://github.com/example/project/pull/42 --json state,isDraft,headRefOid') echo '{"state":"OPEN","isDraft":false,"headRefOid":"0123456789abcdef0123456789abcdef01234567"}';;
  *) exit 31;;
esac`);
shell("glab", "exit 127");
shell("kubectl", `[ "$*" = 'config get-contexts -o name' ]
printf '%s\\n' local-sandbox shared-staging
i=0
while [ "$i" -lt 64 ]; do printf 'service-%s\\n' "$i"; i=$((i+1)); done`);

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
if (rerun) {
  const importSettings = () => bb("tavern", "settings", "import", "--toml", `[quests]\nhouseRules = "${oldRules}"`, "--apply");
  const firstCard = (threadId: string, question: (ask: AskView) => boolean) =>
    until("setup question", async () => (await rpc<AskView[]>("ask.list", {})).find(ask => ask.threadId === threadId && question(ask)),
      (value): value is AskView => value !== undefined).then(value => value!);
  const answer = (ask: AskView, value: unknown) => rpc("ask.answer", { id: ask.id, version: ask.version, answer: value });
  await importSettings();
  const kept = await start();
  const keep = await firstCard(kept.threadId, ask => ask.question === "Keep your current setup?");
  assert.equal((await status()).progress?.stage, "asking");
  await answer(keep, { action: "option", option: 1 });
  const keptStatus = await until("Keep all read-back", status, row => row.progress?.stage === "done");
  assert.deepEqual(keptStatus.progress?.changed, []);
  assert.equal(keptStatus.progress?.checks?.settings, "The current settings match.");
  assert(await setting("houseRules") === oldRules);
  assert.deepEqual(await rpc("settings.pending", { threadId: kept.threadId }), []);
  const reviewing = await start();
  assert.notEqual(reviewing.threadId, kept.threadId);
  const review = await firstCard(reviewing.threadId, ask => ask.question === "Keep your current setup?");
  assert.equal((await status()).progress?.stage, "asking");
  await answer(review, { action: "option", option: 2, note: "House rules" });
  const batch = await firstCard(reviewing.threadId, ask => !!ask.questions?.length);
  assert.deepEqual(batch.questions?.map(question => question.header), ["House rules"]);
  assert.equal((await status()).progress?.stage, "asking");
  await answer(batch, { action: "batch", answers: [{ action: "option", option: 1 }] });
  const [preview] = await until("one setup settings card", () => rpc<{ id: string; version: number; changes: SettingsPreview["changed"] }[]>(
    "settings.pending", { threadId: reviewing.threadId }), rows => rows.length === 1);
  assert.equal((await status()).progress?.stage, "preview");
  assert.deepEqual(preview.changes.map(({ key, before }) => [key, before]), [["houseRules", oldRules]]);
  assert.equal(await setting("houseRules"), oldRules);
  await rpc("settings.answer", { id: preview.id, version: preview.version, answer: { action: "approve" } });
  await until("settings applied", status, row => row.progress?.stage === "applied");
  const done = await until("changed rerun read-back", status, row => row.progress?.stage === "done");
  assert.deepEqual(done.progress?.changed, ["House rules"]);
  assert.equal(await setting("houseRules"), preview.changes[0].after);
  using evidenceDb = new DatabaseSync(join(root, "data", "plugins", "tavern", "data.db"), { readOnly: true });
  assert.equal(evidenceDb.prepare("SELECT count(*) AS count FROM setup_holds").get()?.count, 0);
  assert.equal(readFileSync(probeLog, "utf8").match(/pr view .*\/pull\/42/g)?.length, 2);
  for (const { threadId } of [kept, reviewing]) {
    const log = JSON.parse(await bb("thread", "log", threadId, "--json", "--all"));
    const requests = log.filter((row: { type: string; data: { input: { text?: string }[] } }) => row.type === "client/turn/requested" &&
      row.data.input.some(part => /Your setup answers?:|The user applied your settings card/.test(part.text ?? "")));
    assert.equal(requests.length, threadId === kept.threadId ? 1 : 3);
    for (const row of requests) assert.equal(row.data.input[0].visibility, "agent-only");
    await bb("thread", "archive", threadId);
  }
  console.log("PASS: Keep all went straight to checks; Review some opened one-part batch, then one settings card; Apply, read-back, no holds and one silent delivery per answer.");
  process.exit(0);
}
const [{ threadId }, duplicate] = await Promise.all([start(), start()]);
assert.equal(duplicate.threadId, threadId);
assert.equal((await status()).state, "in-progress");
const messages = () => bb("thread", "messages", threadId, "--json", "--all");
try {
  await until("the agent's settings card reply", messages, output => output.includes("Review the settings card when you are ready."));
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
assert.equal(db.prepare("SELECT count(*) AS count FROM settings_pending").get()?.count, 1);
assert.equal(db.prepare("SELECT count(*) AS count FROM setup_holds").get()?.count, 0);
assert.equal((await status()).progress?.stage, "preview");
const pending = await rpc<{ id: string; version: number; changes: SettingsPreview["changed"] }[]>("settings.pending", { threadId });
const decisions = await rpc<{ kind: string; messageId: string | null }[]>("thread.decisions", { threadId });
assert(decisions.some(item => item.kind === "settings" && item.messageId === null), "The setup card should be docked above the composer.");
assert.equal(pending.length, 1);
assert.equal(await setting("houseRules"), "");
assert.equal(await setting("alwaysAsk"), "production, credential");
const { id, version, changes } = pending[0];
if (process.argv.includes("--inspect")) {
  console.log(JSON.stringify({ threadId, id, version, roomUrl: `${scratch.url}/plugins/tavern/tavern/room` }));
} else {
  await rpc("settings.answer", { id, version, answer: { action: "approve" } });
  const done = await until("setup read-back", status, row => row.progress?.stage === "done");
  assert.equal(done.state, "done");
  assert.equal(done.method, "confirmation");
  assert.deepEqual(done.progress?.changed, ["House rules"]);
  assert.equal(done.progress?.checks?.settings, "The settings match.");
  assert.doesNotMatch(await bb("tavern", "status"), /Tavern is using its defaults/);
  for (const { key, after } of changes) assert.deepEqual(await setting(key), after);
  assert.ok(readFileSync(probeLog, "utf8").trim().split("\n").includes("auth status"));
  assert.match(readFileSync(probeLog, "utf8"), /pr view .*\/pull\/42/);
  assert.equal(db.prepare("SELECT count(*) AS count FROM setup_holds").get()?.count, 0);
  await bb("thread", "archive", threadId);
  console.log("PASS: scripted Pi discovery, zero holds, one ordinary-settings card, Apply, read-back checks and setup complete.");
}
