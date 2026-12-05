import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch({ sandboxed: true });
const { bb, root, labDataDir } = scratch;
await assertLabAbsent(scratch);
const bin = join(root, "bin"), lab = stageLab(root);
const stateFile = join(root, "forge-state.json");
const extension = join(root, "home/.pi/agent/extensions");
const { cwd } = scratchRepo(root);
const git = (...argv: string[]) => execFileSync("git", argv, { cwd, encoding: "utf8" }).trim();
const first = "https://github.com/team/app/pull/1", second = "https://github.com/team/app/pull/2",
  draft = "https://github.com/team/app/pull/4";
git("remote", "set-url", "origin", "https://github.com/team/app");
const callsFile = join(root, "forge-calls.jsonl"), draftFile = join(root, "forge-draft.txt");
const forgeState = (states: string[], author = "fixture-writer") => writeFileSync(stateFile, JSON.stringify({ states, author }));
forgeState(["OPEN", "OPEN", "OPEN"]);
const gh = join(bin, "gh");
assert(!existsSync(gh));
writeFileSync(gh, `#!/usr/bin/env node
const fs = require("node:fs");
const { states, author } = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}));
const git = (...argv) => require("node:child_process").execFileSync("git", argv, { encoding: "utf8" }).trim();
const branch = git("symbolic-ref", "--short", "HEAD"), head = git("rev-parse", "HEAD");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ cwd: process.cwd(), branch, head, args }) + "\\n");
const url = n => "https://github.com/team/app/pull/" + n;
const n = Number(args[2]?.split("/").pop());
const [group, action] = args;
let result;
if (args.join(" ") === "api --hostname github.com user") result = { login: "fixture-writer" };
if (group === "pr" && action === "create" && args.includes("--draft")) {
  fs.writeFileSync(${JSON.stringify(draftFile)}, new Date().toISOString(), { flag: "wx" });
  console.log(url(4));
  process.exit(0);
}
const draft = fs.existsSync(${JSON.stringify(draftFile)});
if (group === "pr" && action === "list") result = [{ url: url(draft ? 4 : 1), headRefName: branch, isCrossRepository: false }];
if (group === "pr" && action === "view" && (n === 4 ? draft : states[n - 1])) result = {
  state: n === 4 ? "OPEN" : states[n - 1], isDraft: n === 4, headRefOid: head, url: url(n),
  isCrossRepository: n !== 1 && n !== 4, author: { login: n === 4 ? "fixture-writer" : n === 1 ? author : "another-author" },
  headRefName: branch, createdAt: n === 4 ? fs.readFileSync(${JSON.stringify(draftFile)}, "utf8") : "2025-01-01T00:00:00Z",
};
if (group === "pr" && action === "edit" && n === 4 && args[3] === "--add-reviewer") result = "Recorded fixture review request";
if (result === undefined) throw new Error("Unexpected fake forge action");
console.log(JSON.stringify(result));
`, { mode: 0o700, flag: "wx" });
mkdirSync(extension, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extension, "scripted-provider.ts"), { errorOnExist: true, force: false });
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
writeFileSync(join(bin, "pi"), `#!/bin/sh\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });

async function until(label: string, test: () => Promise<boolean> | boolean, timeout = 25_000) {
  const end = Date.now() + timeout;
  do {
    if (await test()) return;
    await setTimeout(350);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${label}`);
}
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Work tracks fixture", "--root", cwd, "--json"));
try {
  await bb("plugin", "install", lab, "--yes");
  await bb(labId, "settings", "set", "keeperModel=tavern-fixture/scripted");
  const { quest: { questId }, keeper: { threadId } } = JSON.parse(
    await bb(labId, "start", "Test two fixture work tracks", "--project", project, "--json"));
  using db = new DatabaseSync(join(labDataDir, "data.db"), { readOnly: true });
  const idle = () => until("Keeper idle", async () => {
    const { thread } = JSON.parse(await bb("thread", "show", threadId, "--json"));
    assert.notEqual(thread.status, "error", JSON.stringify(thread));
    return thread.status === "idle";
  });
  const send = async (tool: string, input: object) => {
    await idle();
    await bb("thread", "tell", threadId, `fixture-work ${JSON.stringify({ tool, input })}`, "--json");
  };
  const work = (input: object) => send("work", input);
  const items = () => db.prepare("SELECT id, state, own, url FROM work_items WHERE quest_id = ? ORDER BY id").all(questId);
  await work({ action: "plan", items: [
    { id: "W1", title: "One", track: "A" }, { id: "W2", title: "Two", track: "A" },
    { id: "W3", title: "Three", track: "B", dependsOn: ["W1", "W2"] },
  ] });
  await until("three planned work items", () => items().length === 3);
  forgeState(["OPEN", "OPEN", "OPEN"], "other-author");
  await work({ action: "register", id: "W1", forge: "github", url: first });
  await until("unverified registration", () => items()[0]?.url === first && items()[0]?.own === 0);
  forgeState(["OPEN", "OPEN", "OPEN"]);
  await work({ action: "register", id: "W1", forge: "github", url: first });
  await idle();
  assert.equal(items()[0]?.own, 0, "Explicit registration is tracking only, even for the authenticated author.");
  await work({ action: "register", id: "W2", forge: "github", url: second });
  await until("external PR registered for tracking only", () => items()[1]?.url === second && items()[1]?.own === 0);
  await work({ action: "register", id: "W3", forge: "github", url: "https://github.com/team/app/pull/3" });
  await until("all PRs registered", () => items().every(row => !!row.url));
  const receipts = () => readGuardRecords(grantDirectory(labDataDir, threadId));
  await send("bash", { command: `gh pr edit ${first} --add-reviewer fixture-reviewer` });
  await until("explicitly registered PR review request held", () => receipts().some(row => row.decision === "held" && row.match.target === first));
  await send("bash", { command: `gh pr edit ${second} --add-reviewer fixture-reviewer` });
  await until("other PR review request held", () => receipts().some(row => row.decision === "held" && row.match.target === second));
  await send("bash", { command: "gh pr create --draft" });
  try { await until("verified receipt ownership", () => items().some(row => row.url === draft && row.own === 1)); }
  catch (error) {
    console.log("Work rows:", JSON.stringify(items()));
    console.log("Fake forge requests:", readFileSync(callsFile, "utf8"));
    console.log(await bb("thread", "messages", threadId, "--json"));
    throw error;
  }
  await send("bash", { command: `gh pr edit ${draft} --add-reviewer fixture-reviewer` });
  await until("own draft review request recorded", () => receipts().some(row => row.decision === "recorded" && row.match.target === draft));
  console.log("Same-author and unrelated registrations held; a new draft with a matching guard receipt recorded its review request.");
  forgeState(["MERGED", "OPEN", "OPEN"]);
  await work({ action: "refresh", id: "W1" });
  await until("first merge recorded", () => items().find(row => row.id === "W1")?.state === "merged");
  const unblock = () => db.prepare("SELECT payload, state FROM outbox WHERE quest_id = ? AND kind = 'work-unblocked'").all(questId);
  assert.equal(unblock().length, 0);
  forgeState(["MERGED", "MERGED", "OPEN"]);
  await work({ action: "refresh", id: "W2" });
  await until("track B wake queued", () => unblock().some(row => row.state === "pending" && String(row.payload).includes("W3 on track B")));
  await until("exactly one track B wake sent", () => unblock().length === 1 && unblock()[0].state === "sent", 145_000);
  console.log("The first merge did not wake the Keeper; the final dependency woke it once for W3 on track B.");
  await send("plan", { basedOn: 0, section: "doneWhen", id: "ship", text: "Merge the first change" });
  await until("plan saved", () => !!db.prepare("SELECT 1 FROM history WHERE quest_id = ? AND kind = 'plan-changed'").get(questId));
  await send("close", { summary: "Fixture complete", notDone: "One change stayed open", doneWhen: [{ id: "ship", evidence: "W1" }] });
  const card = () => db.prepare("SELECT id, version, why FROM asks WHERE quest_id = ? AND question = 'Close this quest?' AND answer IS NULL")
    .get(questId) as { id: string; version: number; why: string } | undefined;
  const questState = () => db.prepare("SELECT state FROM quests WHERE quest_id = ?").get(questId)?.state;
  await until("native Close card", () => !!card());
  const { id, version, why } = card()!;
  assert.match(why, /met, merged work item W1/);
  assert.equal(questState(), "open");
  const input = join(root, "close.json");
  writeFileSync(input, JSON.stringify({ id, version, answer: { action: "option", option: 1 } }));
  await bb("plugin", "rpc", "call", labId, "ask.answer", "--json", "--input-file", input);
  await until("user-approved closure", () => questState() === "closed");
  console.log("The quest stayed open until the live Close card was answered; then it closed.");
} finally {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
