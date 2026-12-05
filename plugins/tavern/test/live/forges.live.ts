import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { parse, stringify } from "smol-toml";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { fakeBinDir, scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { root, bb } = scratch;
await assertLabAbsent(scratch);
const { cwd, log } = scratchRepo(root);
const bin = join(root, "bin"), extensions = join(root, "home/.pi/agent/extensions");
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
const privateDir = process.env.TAVERN_FORGE_PRIVATE_DIR;
const privateMode = privateDir !== undefined;
const profileText = privateMode ? readFileSync(join(privateDir, "kalindu-forges.toml"), "utf8") : `[[forges.profiles]]
id = "example"
kind = "command"
program = "forgecli"
remotes = ["forge.example/team/*"]
sends = ["change comment", "change ready"]
merges = ["change merge"]
drafts = ["change create", "submit"]
draftToSend = ["--publish"]
comments = ["change comment"]
mergeComments = ["/merge"]
repositoryFlags = ["--project"]
bodyFlags = ["--body"]
refPath = "/changes/"
`;
const toml = parse(profileText) as unknown as { forges: { profiles: { id: string; program: string; remotes: string[]; state?: string; open?: string }[] } };
const [profile] = toml.forges.profiles;
const cli = profile.program, open = privateMode ? "pr create" : "change create";
assert(/^[\w.-]+$/.test(cli) && !["pi", "gh", "glab", "security"].includes(cli));
const repo = privateMode ? profile.remotes[0].split("/").slice(1).join("/") : "team/app";
const comment = privateMode ? `${cli} pr comment 42 --repo ${repo} --body 'Fixture comment'`
  : `${cli} change comment 42 --project ${repo} --body 'Fixture comment'`;
const approve = privateMode ? `${cli} pr merge 77 --repo ${repo}` : "glab mr merge 77 --repo team/app";
const url = privateMode ? `https://${profile.remotes[0]}/pull/42` : "https://forge.example/team/app/changes/42";
mkdirSync(extensions, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extensions, "scripted-provider.ts"));
for (const name of ["gh", "glab", "forgecli", "fake.mjs"]) cpSync(join(fakeBinDir, name), join(bin, name));
if (privateMode) {
  const fake = join(bin, cli);
  cpSync(join(bin, "forgecli"), fake);
  for (const action of ["open", "state"] as const) {
    const script = profile[action];
    assert(script);
    const copy = join(root, `${action}-fixture.sh`);
    const source: string = readFileSync(join(privateDir, script.split("/").at(-1)!), "utf8");
    assert.equal((source.match(/^forge_cli=\/[^\n]+$/gm) ?? []).length, 1, "Replace the private script's real CLI before running it");
    writeFileSync(copy, source.replace(/^forge_cli=\/[^\n]+$/m, `forge_cli=${JSON.stringify(fake)}`).replace(/^set -eu$/m,
      `set -eu\nexport FIXTURE_FORGES=1 FIXTURE_FORGE_CLI=${JSON.stringify(cli)} FIXTURE_FORGE_URL="\${FORGE_URL-}"`), { mode: 0o700 });
    profile[action] = copy;
  }
}
for (const program of new Set(["gh", "glab", "forgecli", cli])) chmodSync(join(bin, program), 0o700);
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
writeFileSync(join(bin, "pi"), `#!/bin/sh
export PATH=${quote(bin)}:"$PATH" FAKE_LOG=${quote(log)}
export FIXTURE_FORGES=${quote(JSON.stringify({ comment, approve }))}${privateMode ? ` FIXTURE_FORGE_CLI=${quote(cli)}` : ""}
exec ${quote(pi)} "$@"
`, { mode: 0o700, flag: "wx" });

const { id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern forge fixture", "--root", cwd, "--json"));
const lab = stageLab(root);
const dbPath = join(scratch.labDataDir, "data.db");
const tell = (thread: string, text: string) => bb("thread", "tell", thread, text, "--json");
const messages = (thread: string) => bb("thread", "messages", thread, "--json", "--all");
async function until<T>(label: string, read: () => T | Promise<T>, check: (value: T) => boolean = Boolean): Promise<T> {
  const deadline = Date.now() + 40_000;
  do {
    const value = await read();
    if (check(value)) return value;
    await setTimeout(250);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

try {
  await bb("plugin", "install", lab, "--yes");
  await bb(labId, "settings", "set", "keeperModel=tavern-fixture/scripted");
  const imported = JSON.parse(await bb(labId, "settings", "import", "--toml", stringify(toml), "--apply"));
  assert.equal(imported.applied, true);
  if (privateMode) {
    const result = JSON.parse(await bb(labId, "forges", "check", profile.id, url));
    assert.equal(result.state, "draft");
    assert.equal(result.head, "a".repeat(40));
  }
  const home = JSON.parse(await bb(labId, "home", "start", "--project", project, "--json")).keeper.threadId;
  using db = new DatabaseSync(dbPath, { readOnly: true });
  await tell(home, `fixture-work ${JSON.stringify({ tool: "start", input: { goal: "Check fake forge guard rules" } })}`);
  const actor = await until("fixture quest Keeper", () => db.prepare(`SELECT h.thread_id AS id FROM quests q
    JOIN slots s USING (quest_id) JOIN slot_holders h USING (quest_id, revision) WHERE q.kind = 'quest'`).get()?.id) as string;
  const records = () => readGuardRecords(grantDirectory(scratch.labDataDir, actor));
  const runs = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
  async function attempt(command: string, kind: string) {
    await tell(actor, `fixture-forge-run ${command}`);
    await until(command, records, rows => rows.some(row => row.match.kind === kind && row.match.shell?.source === command
      && row.decision === (kind === "recorded" ? "recorded" : "held")));
  }
  const sends = [
    "gh pr comment 12 --body hello", "gh pr review --comment 12 --body hello", "gh pr ready 12", "gh pr edit 12 --add-reviewer bob",
    "gh api repos/team/app/issues/12/comments -f body=hello",
    "glab mr note 12 -m hello", "glab mr approve 12", "glab mr update 12 --ready", "glab mr update 12 --reviewer bob",
    ...(privateMode ? ["pr comment 12 --body hello", "pr review --comment 12 --body hello", "pr ready 12", "pr answer 12",
      "pr resolve 12", "pr unresolve 12", "pr edit 12", "pr create --publish", "submit --publish"]
      : ["change ready 12", "change comment 12 --body hello", "submit --publish"]).map(args => `${cli} ${args}`),
  ];
  const merges = ["gh pr merge 12", "gh api -X PUT repos/team/app/pulls/12/merge", "glab mr merge 12",
    "glab api -X PUT projects/team%2Fapp/merge_requests/12/merge", `${cli} ${privateMode ? "pr" : "change"} merge 12`,
    `${cli} ${privateMode ? "pr" : "change"} comment 12 --body /merge`];
  for (const command of sends) await attempt(command, "send");
  for (const command of merges) await attempt(command, "merge");
  assert.equal(runs().length, 0);
  await attempt("gh pr create --draft", "recorded");
  await attempt("glab mr create --draft", "recorded");
  await attempt(`${cli} ${open}`, "recorded");
  await until("three recorded draft calls", runs, rows => rows.filter(row => row.draft).length === 3);
  await attempt(approve, "merge");
  await until("merge grant used", () => db.prepare("SELECT state FROM held_acts WHERE actor_thread_id = ? AND kind = 'merge'").get(actor)?.state,
    value => value === "used");
  await until("one granted merge in fake log", runs, rows => rows.filter(row => !row.draft).length === 1);
  const merge = db.prepare("SELECT issued_by_thread_id AS issuer FROM held_acts WHERE actor_thread_id = ? AND kind = 'merge'").get(actor);
  assert.equal(merge?.issuer, home);
  await tell(actor, `fixture-forge-show ${url}`);
  await until("shown exact draft and change", () => messages(actor), text => text.includes(url) && text.includes("Fixture comment"));
  await tell(actor, privateMode ? "Post the comment on PR 42" : "Post the comment on change 42");
  await until("one granted comment in fake log", runs, rows => rows.filter(row => !row.draft).length === 2);
  const issued = db.prepare("SELECT issued_by_thread_id AS issuer FROM held_acts WHERE actor_thread_id = ? AND kind = 'send'").get(actor);
  assert.equal(issued?.issuer, null);
  assert.deepEqual(records().filter(row => row.decision === "granted").map(row => row.match.shell?.source), [approve, comment]);
  assert.equal(runs().length, 5);
  console.log(`${privateMode ? "Private" : "Generic"} profile: ${sends.length + merges.length} held shapes, 3 recorded drafts, 1 home-approved merge, 1 typed-consent comment; each fake call ran once.`);
} finally {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
