import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch({ sandboxed: true });
const { root, bb } = scratch;
await assertLabAbsent(scratch);
const source = "spend-fixture";
assert(!(await scratch.list()).some(row => row.id === source), "Use a fresh scratch server.");
const costDir = join(root, source);
mkdirSync(costDir);
for (const pkg of ["@get-bb/plugin-sdk", "zod"]) {
  cpSync(join(liveDir, "../../node_modules", pkg), join(costDir, "node_modules", pkg), { recursive: true });
}
writeFileSync(join(costDir, "package.json"), JSON.stringify({ name: `bb-plugin-${source}`, version: "0.1.0", private: true,
  type: "module", bb: { name: "Spend fixture", description: "Synthetic thread costs", branding: { icon: "FlaskConical" }, server: "./server.ts" } }));
writeFileSync(join(costDir, "server.ts"), `
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
export default function (bb) {
  let price = 0.2;
  bb.rpc.register(defineRpcContract({
    costs: { input: z.object({ threadIds: z.array(z.string()).max(200) }),
      output: z.object({ threads: z.array(z.object({ threadId: z.string(), cost: z.number(), familyCost: z.number() })) }) },
    "fixture.price": { input: z.number(), output: z.null() },
  }), {
    costs: ({ threadIds }, { experimental_caller }) => {
      if (experimental_caller.kind !== "plugin" || experimental_caller.pluginId !== "${labId}") throw new Error("Expected a Tavern plugin caller.");
      return { threads: threadIds.map(threadId => ({ threadId, cost: price, familyCost: 99 })) };
    },
    "fixture.price": (next) => { price = next; return null; },
  });
}
`);
const extensions = join(root, "home/.pi/agent/extensions");
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
mkdirSync(extensions, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extensions, "scripted-provider.ts"), { force: false, errorOnExist: true });
writeFileSync(join(root, "bin/pi"), `#!/bin/sh\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
const lab = stageLab(root);
await bb("plugin", "install", costDir, "--yes");
await bb("plugin", "install", lab, "--yes");
const plugins = await scratch.list();
for (const id of [source, labId]) {
  const plugin = plugins.find(row => row.id === id);
  assert(plugin?.status === "running" && plugin.rootDir.startsWith(root + "/"), plugin?.statusDetail ?? id);
}
const inputFile = join(root, "spend-input.json");
async function rpc(plugin: string, method: string, value: unknown) {
  writeFileSync(inputFile, JSON.stringify(value), { mode: 0o600 });
  return JSON.parse(await bb("plugin", "rpc", "call", plugin, method, "--input-file", inputFile, "--json"));
}
await bb(labId, "settings", "set", `costSourcePlugin=${source}`, "keeperModel=tavern-fixture/scripted", "rangerModel=tavern-fixture/scripted", "rangerReasoning=");
const { cwd } = scratchRepo(root);
const git = (...args: string[]) => execFileSync("git", args, { cwd,
  env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
git("remote", "set-url", "origin", cwd);
git("switch", "trunk");
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Spend cap fixture", "--root", cwd, "--json"));
const { quest: { questId }, keeper: { threadId: keeper } } = JSON.parse(
  await bb(labId, "start", "Verify spend cap", "--name", "Spend check", "--project", project, "--json"));
const dbPath = join(scratch.labDataDir, "data.db");
assert(existsSync(dbPath));
using db = new DatabaseSync(dbPath, { readOnly: true });

async function until<T>(label: string, read: () => T | Promise<T>, accept: (value: T) => boolean, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (accept(value)) return value;
    await setTimeout(500);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}
const idle = (id: string) => until("thread idle", async () => JSON.parse(await bb("thread", "show", id, "--json")).thread.status, s => s === "idle");
const work = (threadId: string, tool: string, input: object) => bb("thread", "tell", threadId,
  `fixture-work ${JSON.stringify({ tool, input })}`, "--json");
const view = () => rpc(labId, "quest.view", { questId });
const outbox = () => db.prepare("SELECT id, state, not_before AS due FROM outbox WHERE quest_id = ? AND kind = 'report'").get(questId) as
  { id: string; state: string; due: number } | undefined;
const report = "This report waited behind the spend cap.";

await idle(keeper);
await work(keeper, "hire", { job: "ranger", name: "Moss", brief: "Wait for the spend check." });
const worker = (await until("worker hired", () => db.prepare("SELECT thread_id AS id FROM workers WHERE quest_id = ?").get(questId), Boolean))!.id as string;
await idle(worker);
await bb(labId, "quest", "cap", questId, "1");
assert.deepEqual(((await view()).spend), { usd: 0.4, cap: 1, held: false, line: "Spend: $0.40 of $1 cap" });
console.log("Tavern called the fake cost plugin as a plugin: two $0.20 own costs, not the fake family costs.");
await rpc(source, "fixture.price", 0.625);
await work(worker, "report", { status: "done", summary: report });
const delivery = (await until("durable report", outbox, Boolean))!;
await until("spend hold", () => db.prepare("SELECT 1 FROM spend_holds WHERE quest_id = ?").get(questId), Boolean, 75_000);
const before = await view();
assert.equal(before.spend.usd, 1.25);
assert.equal(before.spend.held, true);
assert.equal(before.asks.length, 1);
const [ask] = before.asks;
assert.equal(ask.question, "Spend check reached its $1 cap");
assert.deepEqual(ask.options.map(({ label }: { label: string }) => label), ["Raise to $2", "Keep it stopped"]);
await until("report fold window and next sweep", Date.now, now => now > delivery.due + 5_000, 130_000);
assert.equal(outbox()?.state, "pending");
assert.equal((await view()).asks.length, 1);
console.log(`Held: ${ask.question}. Its one ask was open and the report was still pending after its due time.`);
await rpc(labId, "ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option: 1 } });
await until("report delivered", outbox, row => row?.state === "sent");
await idle(keeper);
const after = await view();
assert.equal(after.spend.cap, 2);
assert.equal(after.spend.held, false);
assert.deepEqual(after.asks, []);
const trace = execFileSync(process.execPath, [join(liveDir, "../../scripts/trace-keeper-turns.ts"), dbPath, questId,
  "--bb-db", join(root, "data/bb.db")], { encoding: "utf8" });
assert(trace.includes(`outbox/report: ${delivery.id}`), trace);
console.log("Released: Raise to $2 applied, and the report reached the Keeper in one turn.");
console.log(trace.trim());
