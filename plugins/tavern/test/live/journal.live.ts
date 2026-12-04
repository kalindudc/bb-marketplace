import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { root, bb } = scratch;
await assertLabAbsent(scratch);
const extension = join(root, "home/.pi/agent/extensions");
const provider = join(extension, "scripted-provider.ts");
const launcher = join(root, "bin/pi");
assert(!existsSync(provider) && !existsSync(launcher), "A Pi fixture is already set up in this scratch root");

let lab: string | undefined;
let project: string | undefined;
let cwd: string | undefined;
let kept = false;
try {
  mkdirSync(extension, { recursive: true });
  cpSync(join(liveDir, "lab/scripted-provider.ts"), provider);
  const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
  writeFileSync(launcher, `#!/bin/sh\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
  cwd = scratchRepo(root).cwd;
  project = JSON.parse(await bb("project", "create", "--name", "Tavern Journal Fixture", "--root", cwd, "--json")).id;
  assert(project);
  lab = stageLab(root);
  await bb("plugin", "install", lab, "--yes");
  const installed = (await scratch.list()).find(({ id }) => id === labId);
  assert.equal(installed?.status, "running", installed?.statusDetail);
  const thread = JSON.parse(await bb("thread", "spawn", "--project", project, "--environment", cwd,
    "--provider", "pi", "--model", "tavern-fixture/scripted", "--permission-mode", "full",
    "--title", "Journal fixture", "--prompt", "fixture-journal-tools", "--json"));
  assert.equal(thread.projectId, project);
  assert.equal(typeof thread.id, "string");
  const threadId: string = thread.id;
  const transcript = (id: string) => bb("thread", "messages", id, "--format", "verbose", "--limit", "1");
  async function waitForTurn(id: string, text: string, before?: string) {
    const deadline = Date.now() + 15_000;
    do {
      const { thread } = JSON.parse(await bb("thread", "show", id, "--json"));
      if (thread.status === "error") throw new Error(`Fixture Pi turn failed: ${await transcript(id)}`);
      if (thread.status === "idle") {
        const messages = await transcript(id);
        if (messages !== before && messages.includes(text)) return;
      }
      await setTimeout(150);
    } while (Date.now() < deadline);
    throw new Error(`Expected fixture text "${text}": ${await transcript(id)}`);
  }
  await waitForTurn(threadId, "Fixture tools: lab_journal; journal skill: true");
  const rpcInput = join(root, "journal-input.json");
  async function get(id = threadId) {
    writeFileSync(rpcInput, JSON.stringify({ threadId: id }), { mode: 0o600 });
    const raw = await bb("plugin", "rpc", "call", labId, "journal.get", "--json", "--input-file", rpcInput);
    return JSON.parse(raw);
  }
  async function action(input: Record<string, unknown>, expected = "Fixture journal: {\"progress\"") {
    const before = await transcript(threadId);
    await bb("thread", "tell", threadId, `fixture-journal ${JSON.stringify(input)}`, "--json");
    await waitForTurn(threadId, expected === "added" ? 'Fixture journal: {"id":' : expected, before);
  }
  await action({ action: "add", text: "Check the fixture" }, "added");
  const { id } = (await get()).entries[0];
  await action({ action: "start", id });
  assert.equal((await get()).entries[0].status, "doing");
  const evidence = [{ kind: "command", ref: "npm test", detail: "Scripted success", exitCode: 0 }];
  await action({ action: "done", id, evidence });
  const done = await get();
  assert.equal(done.done, 1);
  assert.deepEqual(done.entries[0].evidence, evidence);
  console.log("PASS: Plain Pi sees lab_journal and the journal skill only; add, start and done with evidence give 1 of 1.");

  writeFileSync(rpcInput, JSON.stringify({ threadId }), { mode: 0o600 });
  const preview = JSON.parse(await bb("plugin", "rpc", "call", labId, "journal.preview", "--json", "--input-file", rpcInput));
  assert.deepEqual(preview, { done: 1, total: 1, blocked: 0, readOnly: false, entries: [] });

  await bb("plugin", "reload", labId);
  assert.deepEqual(await get(), done);
  await action({ action: "undo" });
  assert.equal((await get()).entries[0].status, "doing");
  await action({ action: "done", id, evidence });
  await action({ action: "get", id });
  await action({ action: "list" });
  await action({ action: "add", text: "Capture the result" }, "added");
  const step = (await get()).entries[1].id;
  await action({ action: "move", id: step, before: id });
  await action({ action: "update", id: step, text: "Capture the segment" });
  await action({ action: "block", id: step, text: "Waiting for review" });
  await action({ action: "note", id: step, text: "Open the journal segment to inspect it" });
  assert.equal((await get()).blocked, 1);
  await action({ action: "reopen", id });
  await action({ action: "delete", id: step });
  await action({ action: "clear", all: true });
  assert.equal((await get()).total, 0);
  await action({ action: "undo" });
  await action({ action: "done", id, evidence });
  await action({ action: "undo" });
  await action({ action: "done", id, evidence });

  const fork = JSON.parse(await bb("thread", "fork", threadId, "--title", "Journal fork", "--json"));
  assert.equal(typeof fork.id, "string", JSON.stringify(fork));
  const forked = await get(fork.id);
  assert.deepEqual(forked.entries, (await get()).entries);
  assert.equal(forked.canUndo, false);
  assert.deepEqual(forked.history, []);
  await bb("thread", "archive", fork.id, "--json");
  await bb("thread", "archive", threadId, "--json");
  await bb("thread", "unarchive", threadId, "--json");
  await action({ action: "undo" }, "Nothing to undo");
  const unarchived = await get();
  assert.equal(unarchived.done, 1);
  assert.equal(unarchived.total, 1);
  assert.equal(unarchived.canUndo, false);
  assert.deepEqual(unarchived.entries[0].evidence, evidence);
  assert.match(await bb("tavern-lab", "journal", "--thread", threadId), /1 of 1 complete/);
  console.log("PASS: all 13 actions, reload preserves undo, fork copies entries, archive drops undo, CLI reads 1 of 1.");

  if (process.argv.includes("--inspect")) {
    await action({ action: "add", parent: null, text: "Get approval for the fixture" }, "added");
    const pending = (await get()).entries[1].id;
    await action({ action: "block", id: pending, text: "Waiting for the test window" });
    await action({ action: "add", parent: pending, text: "Confirm the next slot" }, "added");
    await action({ action: "note", id: pending, text: "Pick this up during the next test window." });
    console.log(`Scratch UI: ${scratch.url}; project ${project}; thread ${threadId}; 1 of 3, 1 blocked. Stop the scratch server after inspection.`);
    kept = true;
  }
} finally {
  if (!kept) {
    try {
      if (project) await bb("project", "delete", project, "--yes", "--json");
    } finally {
      if (lab) await removeLab(scratch, lab);
      if (cwd) rmSync(cwd, { recursive: true, force: true });
      rmSync(launcher, { force: true });
      rmSync(provider, { force: true });
    }
  }
}
