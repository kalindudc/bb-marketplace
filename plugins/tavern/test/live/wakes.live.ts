import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { scratchRepo } from "../fixtures/scratch.ts";
import { labId, liveDir, requireScratch } from "./support.ts";

const { bb, root, list, labDataDir } = await requireScratch({ sandboxed: true });
const lab = (await list()).find(plugin => plugin.id === labId);
assert(lab?.status === "running" && lab.rootDir.startsWith(root + "/"),
  "Prepare the current Tavern lab on this disposable scratch server before running wakes; this runner does not install plugins.");
assert(existsSync(join(root, "home/.pi/agent/extensions/scripted-provider.ts")), "The scripted Pi provider fixture must be prepared.");
const dbPath = join(labDataDir, "data.db");
using db = new DatabaseSync(dbPath, { readOnly: true });
assert(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wakes'").get(), "The lab lacks the wakes migration.");

await bb(labId, "settings", "set", "shortestTickMinutes=1", "keeperModel=tavern-fixture/scripted");
const { cwd } = scratchRepo(root);
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Scheduled wake fixture", "--root", cwd, "--json"));
const { quest: { questId }, keeper: { threadId: first } } = JSON.parse(
  await bb(labId, "start", "Test scheduled wakes without a model service", "--project", project, "--json"));

const minute = 60_000;
async function until<T>(label: string, read: () => T | Promise<T>, accept: (value: T) => boolean, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (accept(value)) return value;
    await setTimeout(500);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}
const thread = async (id: string) => JSON.parse(await bb("thread", "show", id, "--json")).thread as { status: string };
const idle = (id: string) => until("Keeper idle", () => thread(id), ({ status }) => status === "idle");
const schedule = (input: object) => bb("thread", "tell", first,
  `fixture-work ${JSON.stringify({ tool: "wake", input: { action: "schedule", ...input } })}`, "--json");
const row = (kind: string) => db.prepare("SELECT id, created_at AS createdAt FROM wakes WHERE quest_id = ? AND kind = ?")
  .get(questId, kind) as { id: string; createdAt: number } | undefined;
const sent = () => (db.prepare("SELECT id FROM outbox WHERE quest_id = ? AND kind = 'wake' AND state = 'sent' ORDER BY rowid")
  .all(questId) as { id: string }[]).map(({ id }) => id);

await idle(first);
await schedule({ inMinutes: 2, note: "Two-minute reminder" });
await until("one-time wake saved", () => row("once"), Boolean);
await idle(first);
await schedule({ everyMinutes: 1, count: 3, until: new Date(Date.now() + 10 * minute).toISOString(), note: "One-minute tick" });
const tick = (await until("tick schedule saved", () => row("tick"), Boolean))!;
const once = row("once")!;
const tickId = (number: number) => `wake:${tick.id}:${number}`;

await until("first tick", sent, ids => ids.includes(tickId(1)), 90_000);
await idle(first);
await bb(labId, "pause");
await setTimeout(Math.max(0, tick.createdAt + 3 * minute + 10_000 - Date.now()));
assert.deepEqual(sent(), [tickId(1)]);
await bb(labId, "resume");
await until("one delayed reminder and one coalesced tick", sent, ids => ids.length >= 3);
assert.deepEqual(new Set(sent()), new Set([tickId(1), tickId(2), `wake:${once.id}:1`]));
await idle(first);

const input = join(root, "wakes-fixture-input.json");
writeFileSync(input, JSON.stringify({ questId, reason: "Verify the next tick follows the slot" }), { mode: 0o600 });
const { threadId: next } = JSON.parse(await bb("plugin", "rpc", "call", labId, "quest.replaceKeeper", "--json", "--input-file", input));
await until("last tick reaches the current Keeper", sent, ids => ids.includes(tickId(3)), 90_000);
await idle(next);
const trace = execFileSync(process.execPath, [join(liveDir, "../../scripts/trace-keeper-turns.ts"), dbPath, questId,
  "--bb-db", join(root, "data/bb.db")], { encoding: "utf8" });
const deliveries = trace.trim().split("\n").flatMap(line => {
  const { thread, turns } = JSON.parse(line) as { thread: string; turns: { provenance: string }[] };
  return turns.filter(({ provenance }) => provenance.startsWith("outbox/wake: ")).map(({ provenance }) => ({
    thread, id: provenance.slice("outbox/wake: ".length),
  }));
});
assert.equal(deliveries.length, 4, trace);
assert.deepEqual(new Set(deliveries.filter(({ thread }) => thread === first).map(({ id }) => id)),
  new Set([tickId(1), tickId(2), `wake:${once.id}:1`]));
assert.deepEqual(deliveries.filter(({ thread }) => thread === next), [{ thread: next, id: tickId(3) }]);
console.log("PASS: pause held both schedules, resume coalesced the missed ticks, and the last tick reached the replacement Keeper.");
console.log(trace.trim());
