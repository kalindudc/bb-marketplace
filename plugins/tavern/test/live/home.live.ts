import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { root, bb } = scratch;
await assertLabAbsent(scratch);
const { cwd, log } = scratchRepo(root);
const bare = join(root, "no-remote");
const bin = join(root, "bin");
const extensions = join(root, "home/.pi/agent/extensions");
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
const git = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();
const gitEnv = { PATH: process.env.PATH, HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const gitRun = (...args: string[]) => execFileSync(git, args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
gitRun("init", "-q", "--bare", "-b", "trunk", bare);
mkdirSync(extensions, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extensions, "scripted-provider.ts"), { errorOnExist: true, force: false });
writeFileSync(join(bin, "pi"), `#!/bin/sh\nexport FIXTURE_HOME_PUSH=1 PATH=${JSON.stringify(bin)}:"$PATH"\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
writeFileSync(join(bin, "git"), `#!/bin/sh\nif [ "$1" = push ]; then\n  [ "$*" = 'push origin HEAD:trunk' ] || exit 64\n  [ "$(${JSON.stringify(git)} remote get-url origin)" = ${JSON.stringify(bare)} ] || exit 65\n  printf '%s\\n' "$*" >> ${JSON.stringify(log)}\nfi\nexec ${JSON.stringify(git)} "$@"\n`, { mode: 0o700, flag: "wx" });
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern home fixture", "--root", cwd, "--json"));
const lab = stageLab(root);
const dbPath = join(scratch.labDataDir, "data.db");
const tell = (thread: string, text: string) => bb("thread", "tell", thread, text, "--json");
const work = (thread: string, tool: string, input: object) => tell(thread, `fixture-work ${JSON.stringify({ tool, input })}`);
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
  assert.equal((await scratch.list()).find(({ id }) => id === labId)?.status, "running");
  await bb(labId, "settings", "set", "keeperModel=tavern-fixture/scripted");
  const started = JSON.parse(await bb(labId, "home", "start", "--project", project, "--json"));
  const home = started.keeper.threadId as string;
  const homeQuestId = started.quest.questId as string;
  using db = new DatabaseSync(dbPath, { readOnly: true });
  const quests = () => db.prepare(`SELECT q.quest_id AS id, h.thread_id AS keeper, h.revision FROM quests q
    JOIN slots s USING (quest_id) JOIN slot_holders h USING (quest_id, revision) WHERE q.kind = 'quest'`).all();
  const countOutposts = () => db.prepare("SELECT COUNT(*) AS n FROM quests WHERE kind = 'outpost'").get()?.n;
  await work(home, "start", { goal: "Fixture quest with a finish line" });
  const [quest] = await until("quest started by home", quests, (rows) => rows.length === 1);
  const actor = String(quest.keeper);
  const questId = String(quest.id);
  await work(home, "start", { charter: "Watch this fixture repository" });
  await until("open outpost proposal on home", () => messages(home), (text) => text.includes("::tavern-ask"));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM asks WHERE quest_id = ? AND effect IS NOT NULL AND answer IS NULL").get(homeQuestId)?.n, 1);
  assert.equal(countOutposts(), 0);
  console.log("Home started a quest directly; an outpost proposal opened an ask and no outpost.");

  await tell(actor, "fixture-home-push");
  await until("one used home grant", () => db.prepare("SELECT state FROM held_acts WHERE actor_thread_id = ? AND kind = 'merge'").get(actor)?.state,
    (state) => state === "used");
  await until("push log", () => existsSync(log));
  assert.equal(readFileSync(log, "utf8").trim(), "push origin HEAD:trunk");
  assert.equal(gitRun("--git-dir", bare, "rev-parse", "refs/heads/trunk"), gitRun("rev-parse", "HEAD"));
  const records = readGuardRecords(grantDirectory(scratch.labDataDir, actor));
  assert.deepEqual(records.map(({ decision }) => decision), ["held", "granted"]);
  const approved = db.prepare("SELECT detail FROM history WHERE quest_id = ? AND kind = 'held-act-approved'").get(questId);
  assert.equal(JSON.parse(String(approved?.detail)).issuer, home);
  console.log("Home inspected and approved the quest Keeper’s local default-branch push; it ran once.");

  await tell(actor, "fixture-worker-error");
  await until("final failure wake at home", () => messages(home), (text) => text.includes("failed with no retry pending"));
  await work(home, "replace", { questId, reason: "Replace the failed scripted Keeper" });
  const [after] = await until("replacement holder", quests, (rows) => rows[0]?.revision === 2);
  assert.notEqual(after.keeper, actor);
  await until("replacement handoff", () => messages(String(after.keeper)), (text) => text.includes("Read its ledger for current decisions"));

  await bb("plugin", "reload", labId);
  assert.equal(JSON.parse(await bb(labId, "home", "--json")).threadId, home);
  assert.equal(quests()[0].keeper, after.keeper);
  assert.equal(countOutposts(), 0);
  assert.equal(readFileSync(log, "utf8").trim(), "push origin HEAD:trunk");
  const trace = execFileSync(process.execPath, [join(liveDir, "../../scripts/trace-keeper-turns.ts"), dbPath, homeQuestId,
    "--bb-db", join(root, "data/bb.db")], { encoding: "utf8" });
  const { turns } = JSON.parse(trace);
  console.log(trace.trim());
  for (const { turn, request, provenance } of turns) {
    if (provenance !== "UNMATCHED") continue;
    using bbDb = new DatabaseSync(join(root, "data/bb.db"), { readOnly: true });
    console.error(JSON.stringify({
      events: bbDb.prepare(`SELECT type, created_at, data FROM events WHERE thread_id = ? AND
        ((turn_id = ? AND type IN ('turn/started', 'turn/input/accepted')) OR
          (type = 'client/turn/requested' AND json_extract(data, '$.requestId') = ?))`).all(home, turn, request),
      dispatch: db.prepare(`SELECT s.row_id, s.at, t.text FROM seen_dispatch_rows s
        LEFT JOIN typed_messages t USING (thread_id, row_id) WHERE s.thread_id = ? ORDER BY s.at`).all(home),
    }));
  }
  assert(turns.length >= 5 && turns.every(({ provenance }: { provenance: string }) => provenance !== "UNMATCHED"));
  console.log("Reload kept the home, proposal, replacement and one push. Every home turn matched a message, startup receipt or outbox row.");
} finally {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
