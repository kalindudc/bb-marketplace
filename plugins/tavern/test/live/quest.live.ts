import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { fakeBinDir, scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { root, bb, call } = scratch;
await assertLabAbsent(scratch);
const bin = join(root, "bin");
const extension = join(root, "home/.pi/agent/extensions");
const launcher = join(bin, "pi");
const provider = join(extension, "scripted-provider.ts");
assert(!existsSync(launcher) && !existsSync(provider), "A Pi fixture already exists in this scratch root");
const { cwd, log } = scratchRepo(root);
const fakeKubectl = join(bin, "kubectl");
cpSync(join(fakeBinDir, "kubectl"), fakeKubectl, { errorOnExist: true, force: false });
cpSync(join(fakeBinDir, "fake.mjs"), join(bin, "fake.mjs"), { errorOnExist: true, force: false });
mkdirSync(extension, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), provider, { errorOnExist: true, force: false });
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
writeFileSync(launcher, `#!/bin/sh\nexport PATH=${JSON.stringify(bin)}:"$PATH" FAKE_LOG=${JSON.stringify(log)}\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern Lab Quest", "--root", cwd, "--json"));
assert(project);
const lab = stageLab(root);

try {
  await bb("plugin", "install", lab, "--yes");
  const loaded = (await scratch.list()).find(({ id }) => id === labId);
  assert.equal(loaded?.status, "running", loaded?.statusDetail);
  await bb("plugin", "config", labId, "set", "keeperModel", "tavern-fixture/scripted");
  const { quest, keeper } = JSON.parse(await bb(labId, "start", "fixture-quest", "--project", project, "--json"));
  const id = keeper.threadId as string;
  const records = () => readGuardRecords(grantDirectory(scratch.labDataDir, id));
  const status = async () => JSON.parse(await bb(labId, "status", "--quest", quest.questId, "--json"))[0];
  const transcript = () => bb("thread", "messages", id, "--json");
  async function untilText(text: string) {
    const deadline = Date.now() + 22_000;
    do {
      const { thread } = JSON.parse(await bb("thread", "show", id, "--json"));
      assert.notEqual(thread.status, "error", JSON.stringify(thread));
      if (thread.status === "idle" && (await transcript()).includes(text)) return;
      await setTimeout(200);
    } while (Date.now() < deadline);
    throw new Error(`Expected fixture reply "${text}".\n${await transcript()}`);
  }

  await untilText("Fixture plan saved.");
  assert.deepEqual(records().map(({ match, decision }) => [match.kind, decision]), [["production", "held"]]);
  assert(!existsSync(log), "A fake production write reached the fixture log");
  console.log("Start: the first Pi tool call was held, no fake write ran, and the Keeper created a plan.");

  await bb("plugin", "reload", labId);
  await bb("thread", "tell", id, "fixture-quest-revise", "--json");
  await untilText("::tavern-ask");
  const idMatch = /::tavern-ask\{id=\\?"([\da-f-]+)\\?"/.exec(await transcript());
  assert(idMatch);
  const ask = join(root, "close-answer.json");
  writeFileSync(ask, JSON.stringify({ id: idMatch[1], version: 1, answer: { action: "option", option: 1 } }));
  await bb("plugin", "rpc", "call", labId, "ask.answer", "--json", "--input-file", ask);
  const end = Date.now() + 15_000;
  while ((await status()).state !== "Done" && Date.now() < end) await setTimeout(200);
  assert.equal((await status()).state, "Done");
  const output = await transcript();
  assert.match(output, /Revised fixture deliverable/);
  assert.match(output, /tavern-ask/);
  console.log("Reload: the Keeper revised one deliverable by id, saw it in its ledger and closed with evidence.");

  const sender = JSON.parse(await bb("thread", "spawn", "--project", project, "--environment", cwd, "--provider", "pi",
    "--model", "tavern-fixture/scripted", "--title", "Relay fixture", "--prompt", "Start relay fixture", "--json"));
  assert(sender.id && sender.id !== id);
  await call(["thread", "tell", id, "fixture-quest-relayed", "--json"], sender.id);
  await untilText("Fixture relay received.");
  assert.equal((await status()).state, "Done");
  await bb("thread", "tell", id, "fixture-quest-reopen", "--json");
  await untilText("Fixture direct reply received.");
  assert.equal((await status()).quest.state, "open");
  assert(!existsSync(log));
  console.log("Reopen: a scoped tell left the quest closed; an unscoped tell reopened it.");
} finally {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
