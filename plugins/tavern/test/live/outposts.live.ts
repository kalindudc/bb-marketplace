import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch({ sandboxed: true });
const { root, bb } = scratch;
await assertLabAbsent(scratch);
const bin = join(root, "bin");
const extensions = join(root, "home/.pi/agent/extensions");
const bbPath = execFileSync("/usr/bin/which", ["bb"], { encoding: "utf8" }).trim();
const piPath = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
const finding = join(root, "finding");
const probe = join(root, "probe");
const status = join(root, "probe-status");
mkdirSync(extensions, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extensions, "scripted-provider.ts"), { errorOnExist: true, force: false });
const script = (path: string, body: string) => writeFileSync(path, "#!/bin/sh\n" + body + "\n", { mode: 0o700, flag: "wx" });
script(join(bin, "bb"), `exec ${JSON.stringify(bbPath)} "$@"`);
script(join(bin, "pi"), `export FIXTURE_OUTPOST_FINDING=${JSON.stringify(finding)} PATH=${JSON.stringify(bin)}:"$PATH"\nexec ${JSON.stringify(piPath)} "$@"`);
script(probe, `if [ "$1" = --help ]; then echo 'tavern-probe: 1'; exit; fi\n[ "$#" = 0 ] || exit 8\n/bin/cat ${JSON.stringify(status)}`);
const probeStatus = (value: string) => writeFileSync(status, JSON.stringify({ v: 1, status: value, summary: `Fixture status is ${value}` }) + "\n");
probeStatus("ok");
const { cwd } = scratchRepo(root);
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern outpost fixture", "--root", cwd, "--json"));
const lab = stageLab(root);
const dbPath = join(scratch.labDataDir, "data.db");
const bbDb = join(root, "data/bb.db");

async function until<T>(label: string, read: () => T | Promise<T>, accept: (value: T) => boolean, ms = 35_000) {
  const end = Date.now() + ms;
  do {
    const value = await read();
    if (accept(value)) return value;
    await setTimeout(500);
  } while (Date.now() < end);
  throw new Error(`Timed out: ${label}`);
}
const idle = (id: string) => until("thread idle", async () => JSON.parse(await bb("thread", "show", id, "--json")).thread.status, status => status === "idle");
const minute = 60_000;

try {
  await bb("plugin", "install", lab, "--yes");
  const model = "tavern-fixture/scripted";
  await bb(labId, "settings", "set", `keeperModel=${model}`, `wandererModel=${model}`, "shortestTickMinutes=1", "probeIntervalMinutes=1",
    `outpostProbes=${JSON.stringify([{ path: probe }])}`);
  const charter = JSON.stringify({ instructions: "Watch the fixture docs", paths: ["docs/**"], probes: [probe] });
  const { quest: { questId }, keeper: { threadId } } = JSON.parse(await bb(labId, "start", charter, "--outpost", "--project", project, "--json"));
  await idle(threadId);
  const hire = { tool: "hire", input: { job: "wanderer", brief: "Check for the scratch finding", roundMinutes: 1 } };
  await bb("thread", "tell", threadId, `fixture-work ${JSON.stringify(hire)}`, "--json");
  await idle(threadId);

  let db = new DatabaseSync(dbPath, { readOnly: true });
  const count = (table: string, predicate: string) => Number(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE quest_id = ? AND (${predicate})`).get(questId)?.n);
  const rounds = () => count("history", "kind = 'worker-round-done'") - 1;
  const deliveries = (kind: string) => Number(db.prepare("SELECT count(*) AS n FROM outbox WHERE quest_id = ? AND kind = ? AND state = 'sent'").get(questId, kind)?.n);
  const trace = () => execFileSync(process.execPath, [join(liveDir, "../../scripts/trace-keeper-turns.ts"), dbPath, questId,
    "--bb-db", bbDb], { encoding: "utf8" }).trim();
  const turns = () => JSON.parse(trace()).turns as { provenance: string }[];
  try {
    await until("initial worker turn and probe schedule", () => count("history", "kind = 'worker-round-done'"), n => n >= 1);
    assert.equal(count("wakes", "state = 'scheduled'"), 2);
    const original = turns().length;
    assert.equal(original, 2, trace());
    console.log("Started one outpost, one standing worker, and one probe. Watching ten one-minute rounds.");
    await until("five quiet rounds", rounds, n => n >= 5, 6 * minute);
    assert.equal(turns().length, original, trace());
    const schedules = () => db.prepare("SELECT id FROM wakes WHERE quest_id = ? AND state = 'scheduled' ORDER BY id").all(questId);
    const before = schedules();
    db.close();
    await bb("plugin", "reload", labId);
    const launcher = process.env.TAVERN_SCRATCH_LAUNCHER;
    if (launcher) execFileSync(launcher, ["restart", root], { stdio: "inherit" });
    db = new DatabaseSync(dbPath, { readOnly: true });
    assert.deepEqual(schedules(), before);
    console.log(`Reload${launcher ? " and restart" : ""} preserved both schedule IDs.`);
    await until("ten quiet rounds", rounds, n => n >= 10, 6 * minute);
    assert.equal(turns().length, original, trace());
    assert.equal(deliveries("all-idle"), 0);
    assert(count("probe_results", "observed = 'ok'") >= 9);
    console.log(`${rounds()} quiet rounds, ${count("probe_results", "observed = 'ok'")} ok probe results, zero extra Keeper turns.`);

    writeFileSync(finding, "fixture finding\n");
    probeStatus("fail");
    await until("one planted finding and one probe change delivered", () => [deliveries("report"), deliveries("probe-change")],
      ([reports, changes]) => reports === 1 && changes === 1, 4 * minute);
    await until("one turn for each delivery", () => turns().length, n => n >= original + 2);
    await idle(threadId);
    assert.equal(turns().length, original + 2, trace());
    assert(turns().every(({ provenance }) => provenance !== "UNMATCHED"), trace());
    console.log(trace());
    await bb(labId, "retire", questId);
    assert.equal(count("wakes", "state <> 'cancelled'"), 0);
    assert.equal(count("workers", "state = 'released'"), 1);
    const results = count("probe_results", "1");
    const roundDeliveries = deliveries("wake");
    await setTimeout(minute + 6_000);
    assert.equal(count("probe_results", "1"), results);
    assert.equal(deliveries("wake"), roundDeliveries);
    assert.equal(turns().length, original + 2);
    console.log("PASS: one Keeper turn for the finding, one for the probe change, and no runs after retirement.");
  } finally {
    if (db.isOpen) db.close();
  }
} finally {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
