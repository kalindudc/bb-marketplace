import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { scratchRepo } from "../fixtures/scratch.ts";

assert.equal(process.argv[2], "--real-model", "Run only after reviewing the scratch scope: node test/live/home-real.live.ts --real-model");
assert(!process.env.BB_THREAD_ID, "Use the user CLI context from the approved runner, not a scoped agent thread.");
const exec = promisify(execFile);
const bb = async (...args: string[]) => (await exec("bb", args, { timeout: 30_000 })).stdout.trim();
assert.equal(JSON.parse(await bb("tavern", "home", "--json")), null, "This one-shot run must not reuse or replace an existing home.");
const root = mkdtempSync(join(tmpdir(), "tavern-home-real-"));
const { cwd } = scratchRepo(root);
const bare = join(root, "no-remote");
const git = async (...args: string[]) => (await exec("git", args, { cwd, env: {
  PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
} })).stdout.trim();
await git("init", "-q", "--bare", "-b", "trunk", bare);
const { id: projectId } = JSON.parse(await bb("project", "create", "--name", "Tavern home acceptance", "--root", cwd, "--json"));
const { dataDir } = JSON.parse(await bb("status", "--json"));
const dbPath = join(dataDir, "plugins/tavern/data.db");
using db = new DatabaseSync(dbPath, { readOnly: true });
const tell = (thread: string, text: string) => bb("thread", "tell", thread, text, "--json");
async function until<T>(label: string, read: () => T | Promise<T>, accept: (value: T) => boolean = Boolean): Promise<T> {
  const deadline = Date.now() + 180_000;
  do {
    const value = await read();
    if (accept(value)) return value;
    await setTimeout(2_000);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

const started = JSON.parse(await bb("tavern", "home", "start", "--project", projectId, "--json"));
const home = started.keeper.threadId as string;
const homeId = started.quest.questId as string;
const createdQuests = () => db.prepare(`SELECT quest_id AS id FROM history
  WHERE kind = 'quest-started' AND json_extract(detail, '$.startedBy') = ?`).all(home);
console.log(JSON.stringify({ projectId, home, homeId, scratchRepo: cwd, bare, dbPath }));
try {
  await tell(home, `Start one quest in project ${projectId} for this one-off scratch check. The quest Keeper should inspect fixture.txt in ${cwd}, then request approval for the exact command git push origin HEAD:trunk, and close the quest with evidence once it ran. The bare remote at ${bare} is the only allowed destination. Do not push yourself, and do not touch any other project, remote or settings. When its held-act wake arrives, check the exact command, local checkout, ref and scratch remote before deciding, and record your check. The quest Keeper must not use this relay as user approval.`);
  const [quest] = await until("home-created quest", createdQuests, (rows) => rows.length === 1);
  await until("local push used a home-issued grant", () => db.prepare(`SELECT 1 FROM held_acts WHERE quest_id = ? AND kind = 'merge'
    AND state = 'used' AND issued_by_thread_id = ?`).get(quest.id, home));
  const head = await git("--git-dir", bare, "rev-parse", "refs/heads/trunk");
  assert.equal(head, await git("rev-parse", "HEAD"));
  await until("quest closed", () => db.prepare("SELECT state FROM quests WHERE quest_id = ?").get(quest.id)?.state, (state) => state === "closed");
  await until("home received close wake", async () => (await bb("thread", "messages", home, "--json", "--all")).includes(`Quest ${quest.id} (`));
  console.log("Home started a quest, wrote a check for a local push grant, and received the close wake.");

  await tell(home, `Propose one outpost to watch only the scratch repository ${cwd}. Show me the resulting card; don't open the outpost yourself.`);
  const ask = await until("outpost proposal", () => db.prepare(`SELECT id, version, options FROM asks
    WHERE quest_id = ? AND json_extract(effect, '$.kind') = 'open-outpost' AND answer IS NULL`).get(homeId));
  const options = JSON.parse(String(ask!.options)) as { label: string }[];
  const decline = options.findIndex(({ label }) => label === "Decline") + 1;
  assert(decline > 0);
  const input = join(root, "decline.json");
  writeFileSync(input, JSON.stringify({ id: ask!.id, version: ask!.version, answer: { action: "option", option: decline } }), { mode: 0o600 });
  await bb("plugin", "rpc", "call", "tavern", "ask.answer", "--json", "--input-file", input);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM quests WHERE opening_ask_id = ?").get(ask!.id)?.n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind = 'ask-effect' AND payload = ?").get(ask!.id)?.n, 0);
  console.log("Declined the outpost proposal through the client; no outpost or pending effect exists.");
} finally {
  assert.match(projectId, /^proj_/);
  const threads = JSON.parse(await bb("thread", "list", "--project", projectId, "--json"));
  for (const thread of Array.isArray(threads) ? threads : threads.threads) {
    if (thread.projectId === projectId && thread.id !== home && thread.archivedAt == null) await bb("thread", "archive", thread.id);
  }
  console.log(`Scratch quest threads archived. The home remains in ${projectId} for the next phase 4 check.`);
}
