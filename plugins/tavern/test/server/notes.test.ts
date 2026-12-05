import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { readFirstLedgerMessage } from "../../src/store/ledger.ts";
import { readSlot, replaceKeeper } from "../../src/store/slots.ts";

const keeper = "thr_fixture_keeper", worker = "thr_fixture_worker", next = "thr_fixture_next", home = "thr_fixture_home";
function fixture() {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId,
    sdk: { projects: { list: async () => [] }, environments: { list: async () => [] } } });
  const db = registerTavern(bb, TAVERN);
  const quest = createQuest(db, { kind: "quest", title: "Review the release", mandate: "Test",
    keeper: { name: "Alder", threadId: keeper } }, 0);
  const main = createQuest(db, { kind: "home", title: "Home", mandate: "Route",
    keeper: { name: "Hazel", threadId: home } }, 0);
  insertWorker(db, { questId: quest.questId, threadId: worker, job: "smith", name: "Birch", family: "test", brief: "Review" });
  return { bb, harness, db, quest, main, call: async (threadId: string, params: object) => JSON.parse(await harness.behavior.callAgentTool("tavern_note", params, { threadId }) as string),
    cli: (op: string, key?: string, value?: string) => harness.behavior.runCli(["settings", op, ...(key ? [value === undefined ? key : `${key}=${value}`] : [])]) };
}
let root: string;
let f: ReturnType<typeof fixture>;
const note = { action: "save", key: "checks", kind: "finding", title: "Release checks", text: "Verified the checks." };
const command = () => join(root, "notes-adapter");
const calls = () => readFileSync(join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line));
const ref = () => ({ questId: f.quest.questId, owner: "keeper", key: note.key });
function fake(marker = "tavern-notes: 1") {
  writeFileSync(command(), `#!${process.execPath}\nconst fs = require('node:fs');
  if (process.argv[2] === '--help') { console.log(${JSON.stringify(marker)}); process.exit(0); }
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  fs.appendFileSync(${JSON.stringify(join(root, "calls"))}, JSON.stringify(input)+'\\n');
  if (input.text === 'fail' && !fs.existsSync(${JSON.stringify(join(root, "allow"))})) { console.error('fixture refused'); process.exit(3); }
  if (input.text === 'bad output') { console.log('not JSON'); process.exit(0); }
  if (input.text === 'oversize') { console.log('x'.repeat(4096)); process.exit(0); }
  if (input.text === 'stall') { setTimeout(() => {}, 10000); return; }
  if (input.text === 'slow revision') { setTimeout(() => console.log(JSON.stringify({v:1,externalId:'external-1'})), 100); return; }
  console.log('diagnostic');
  console.log(JSON.stringify(input.op === 'save' ? {v:1,externalId:input.externalId||'external-1',url:'https://example.com/note'}
    : input.op === 'read' ? {v:1,text:'External text'} : {v:1,results:[{title:'Wider result',snippet:'From the store'}]}));\n`, { mode: 0o700 });
}
beforeEach(() => { root = mkdtempSync(join(realpathSync(tmpdir()), "tavern-notes-")); f = fixture(); });
afterEach(async () => { await f.harness.lifecycle.dispose(); rmSync(root, { recursive: true, force: true }); });

it("writes local Markdown and an index, revises by owner and key, and finds other members' notes", async () => {
  expect((await f.cli("set", "notesFolder", join(root, "local"))).exitCode).toBe(0);
  await expect(f.call(keeper, note)).resolves.toMatchObject({ source: "local", localOnly: true });
  await f.call(worker, { ...note, title: "Worker checks", text: "A second view." });
  await f.call(keeper, { ...note, text: "Verified again." });
  await expect(f.call(worker, { action: "read", key: note.key, owner: "keeper" })).resolves.toMatchObject({ source: "local", text: "Verified again." });
  await expect(f.call(worker, { action: "search", query: "second view" })).resolves.toMatchObject({ results: [{ owner: "Birch", key: note.key }] });
  await expect(f.call(worker, { action: "read", key: "../checks" })).rejects.toThrow();
  const dir = join(root, "local", "unassigned", `${f.quest.questId}-${f.quest.shortName}`);
  expect(readFileSync(join(dir, "keeper-checks.md"), "utf8")).toContain("Verified again.");
  expect(readFileSync(join(dir, "index.md"), "utf8")).toContain("Worker checks");
  expect(await f.harness.behavior.callAgentTool("tavern_ledger", { section: "notes" }, { threadId: keeper }))
    .toContain('"title":"Release checks"');
  await f.call(home, note);
  expect(readFileSync(join(root, "local", "home", f.main.questId, "keeper-checks.md"), "utf8")).toContain(note.text);
  await expect(f.call(worker, { action: "read", key: note.key, quest: f.main.questId })).rejects.toThrow(/own quest/);
  await expect(f.call(home, { action: "read", key: note.key, quest: f.quest.questId })).resolves.toMatchObject({ text: "Verified again." });
});

it("keeps Keeper notes across replacement and refuses former Keepers and nonmembers", async () => {
  await f.call(keeper, note);
  replaceKeeper(f.db, f.quest.questId, readSlot(f.db, f.quest.questId)!.revision, next, "fixture", 10, { name: "Oak" });
  const handoff = { name: "Oak", previousName: "Alder", openJournal: "" };
  expect(readFirstLedgerMessage(f.db, f.quest.questId, handoff)).toContain("Release checks");
  await f.call(next, { ...note, text: "New Keeper revision." });
  await expect(f.call(next, { action: "read", key: note.key })).resolves.toMatchObject({ text: "New Keeper revision." });
  await expect(f.call(keeper, note)).rejects.toThrow(/no longer hold/);
  await expect(f.call("thr_fixture_unrelated", note)).rejects.toThrow(/member/i);
});

it("pins an approved command, syncs and revises its record, reads externally and searches wider", async () => {
  fake();
  const result = await f.harness.behavior.runCli(["settings", "set", `notesCommand=${command()}`], { threadId: keeper });
  const id = JSON.parse(result.stdout!).confirmation;
  expect(id).toBeTypeOf("string");
  expect(JSON.parse((await f.cli("get", "notesCommand")).stdout!)).toBe("");
  const [card] = await f.harness.behavior.callRpc("settings.pending", { threadId: keeper }) as { pinReview: string }[];
  await f.harness.behavior.callRpc("settings.answer", { id, version: 1, pinReview: card.pinReview, answer: { action: "approve" } });
  expect((await f.cli("export")).stdout).toContain(`notesCommand = "${command()}"`);
  await expect(f.call(keeper, note)).resolves.toMatchObject({ source: "command", externalId: "external-1" });
  await f.call(keeper, { ...note, text: "Updated" });
  await expect(f.call(worker, { action: "read", key: note.key, owner: "keeper" })).resolves.toMatchObject({ text: "External text", source: "command" });
  await expect(f.call(worker, { action: "search", query: "store" })).resolves.toMatchObject({ results: [{ title: "Wider result" }], source: "command" });
  expect(calls()).toMatchObject([
    { op: "save", quest: { id: f.quest.questId, projectId: null, projectPath: null }, owner: "keeper", author: { threadId: keeper } },
    { op: "save", externalId: "external-1" }, { op: "read", externalId: "external-1" }, { op: "search", query: "store", limit: 10 },
  ]);
  chmodSync(command(), 0o755);
  await expect(f.call(worker, { ...note, key: "mode" })).resolves.toMatchObject({ localOnly: true, warning: expect.stringMatching(/changed since/) });
  const recheck = await f.harness.behavior.callRpc("settings.recheckPins", {});
  expect(recheck).toMatchObject({ files: [{ key: "notesCommand", before: { mode: 0o700 }, after: { mode: 0o755 } }] });
  expect(calls()).toHaveLength(4);
});

it("requires the help line, keeps a failed revision locally, and only retries on Re-send", async () => {
  fake("wrong protocol");
  const rejected = await f.cli("set", "notesCommand", command());
  expect(rejected.exitCode).toBe(1);
  expect(`${rejected.stdout} ${rejected.stderr}`).toContain("tavern-notes: 1");
  fake();
  expect((await f.cli("set", "notesCommand", command())).exitCode).toBe(0);
  await f.call(keeper, note);
  await expect(f.call(keeper, { ...note, text: "fail" })).resolves.toMatchObject({ localOnly: true, warning: expect.stringMatching(/saved locally.*fixture refused/) });
  expect(calls()).toHaveLength(2);
  await expect(f.call(keeper, { action: "read", key: note.key })).resolves.toMatchObject({ source: "local", text: "fail" });
  writeFileSync(join(root, "allow"), "");
  await expect(f.harness.behavior.callRpc("notes.resend", ref(), {
    experimental_caller: { kind: "plugin", pluginId: "other" },
  })).rejects.toThrow(/Tavern client/);
  expect(calls()).toHaveLength(2);
  expect(f.harness.inspection.registrations.agentTools.some(({ name }) => name.includes("resend"))).toBe(false);
  await expect(f.harness.behavior.callRpc("notes.resend", ref())).resolves.toMatchObject({ localOnly: false, externalId: "external-1" });
  expect(calls().at(-1)).toMatchObject({ op: "save", externalId: "external-1", text: "fail", author: { threadId: keeper } });
  await expect(f.call(keeper, { ...note, text: "bad output" })).resolves.toMatchObject({ localOnly: true, warning: expect.stringMatching(/invalid save response/) });
  expect(calls()).toHaveLength(4);
});

it("refuses writes through a linked quest folder and enforces the configured note size", async () => {
  expect((await f.cli("set", "noteBytes", "5")).exitCode).toBe(0);
  await expect(f.call(keeper, note)).rejects.toThrow(/5 bytes/);
  expect((await f.cli("set", "noteBytes", "30000")).exitCode).toBe(0);
  expect((await f.cli("set", "notesFolder", join(root, "local"))).exitCode).toBe(0);
  mkdirSync(join(root, "local", "unassigned"), { recursive: true });
  symlinkSync(root, join(root, "local", "unassigned", `${f.quest.questId}-${f.quest.shortName}`));
  await expect(f.call(keeper, note)).rejects.toThrow(/symlink/);
});

it("does not replace an existing unrelated index or note file", async () => {
  const dir = join(root, "local", "home", f.main.questId);
  mkdirSync(dir, { recursive: true });
  expect((await f.cli("set", "notesFolder", join(root, "local"))).exitCode).toBe(0);
  const index = join(dir, "index.md");
  writeFileSync(index, "# An unrelated document");
  await expect(f.call(home, note)).rejects.toThrow(/another notes folder|existing index/i);
  expect(readFileSync(index, "utf8")).toBe("# An unrelated document");
  rmSync(index);
  const path = join(dir, "keeper-checks.md");
  writeFileSync(path, "Unrelated file");
  await expect(f.call(home, note)).rejects.toThrow(/already exists/);
  expect(readFileSync(path, "utf8")).toBe("Unrelated file");
});

it("requires confirmation for an agent’s Notes folder and validates the path before opening a card", async () => {
  const set = (value: string) => f.harness.behavior.runCli(["settings", "set", `notesFolder=${value}`], { threadId: keeper });
  for (const value of ["relative", "/tmp/bad\npath", "/tmp/bad\0path"]) {
    const rejected = await set(value);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr).toContain("absolute");
  }
  expect(await f.harness.behavior.callRpc("settings.pending", { threadId: keeper })).toEqual([]);
  const folder = join(root, "chosen");
  const { confirmation: id } = JSON.parse((await set(folder)).stdout!);
  expect(id).toBeTypeOf("string");
  expect(JSON.parse((await f.cli("get", "notesFolder")).stdout!)).toBe("");
  await expect(f.harness.behavior.callRpc("settings.pending", { threadId: keeper })).resolves.toMatchObject([
    { id, changes: [{ key: "notesFolder", before: "", after: folder }] },
  ]);
  await f.harness.behavior.callRpc("settings.answer", { id, version: 1, answer: { action: "approve" } });
  expect(JSON.parse((await f.cli("get", "notesFolder")).stdout!)).toBe(folder);
});

it("queues folder and command changes on one trust card, replacing or withdrawing only from the requesting thread", async () => {
  fake();
  const folder = join(root, "one-card");
  const pending = () => f.harness.behavior.callRpc("settings.pending", {});
  const cli = (threadId: string, ...args: string[]) => f.harness.behavior.runCli(["settings", ...args], { threadId });
  const { confirmation: first } = JSON.parse((await cli(keeper, "set", `notesFolder=${folder}`)).stdout!);
  const blocked = await cli(worker, "set", `notesCommand=${command()}`);
  expect(blocked.exitCode).toBe(1);
  expect(blocked.stderr).toContain("waiting for the user to apply or decline it first");
  expect(await pending()).toMatchObject([{ id: first, changes: [{ key: "notesFolder" }] }]);

  const { confirmation: second } = JSON.parse((await cli(keeper, "set", `notesFolder=${folder}`, `notesCommand=${command()}`)).stdout!);
  expect(second).not.toBe(first);
  expect(await pending()).toMatchObject([{
    id: second, changes: expect.arrayContaining([{ key: "notesFolder", before: "", after: folder },
      { key: "notesCommand", before: "", after: command() }]),
    files: [{ key: "notesCommand", path: command() }],
  }]);
  await expect(f.harness.behavior.callRpc("settings.answer", { id: first, version: 1, answer: { action: "approve" } }))
    .rejects.toThrow(/no longer pending/);
  expect((await cli(worker, "withdraw", second)).exitCode).toBe(1);
  expect((await cli(keeper, "withdraw", second)).exitCode).toBe(0);
  expect(await pending()).toEqual([]);
  expect(JSON.parse((await f.cli("get", "notesFolder")).stdout!)).toBe("");
  expect(JSON.parse((await f.cli("get", "notesCommand")).stdout!)).toBe("");
});

it("skips a missing copy during search and enforces the adjustable key length on writes", async () => {
  const folder = join(root, "local");
  await f.cli("set", "notesFolder", folder);
  await f.call(keeper, note);
  await f.call(keeper, { ...note, key: "other" });
  rmSync(join(folder, "unassigned", `${f.quest.questId}-${f.quest.shortName}`, "keeper-checks.md"));
  const result = await f.call(worker, { action: "search", query: "release checks" });
  expect(result).toMatchObject({ warning: expect.stringMatching(/1 local note/), results: [{ key: "other" }] });
  expect((await f.cli("set", "noteKeyLength", "4")).exitCode).toBe(0);
  await expect(f.call(worker, note)).rejects.toThrow(/4 characters/);
  await expect(f.call(keeper, { action: "read", key: "other" })).resolves.toMatchObject({ text: note.text });
});

it("keeps a local copy and does not retry on command timeout or oversize output", async () => {
  fake();
  expect((await f.cli("set", "notesCommand", command())).exitCode).toBe(0);
  expect((await f.cli("set", "notesCommandTimeoutSeconds", "1")).exitCode).toBe(0);
  expect((await f.cli("set", "notesCommandOutputBytes", "256")).exitCode).toBe(0);
  for (const [text, warning] of [["stall", /timed out/], ["oversize", /output limit/]] as const) {
    await expect(f.call(keeper, { ...note, key: text, text })).resolves.toMatchObject({ localOnly: true, warning });
    await expect(f.call(keeper, { action: "read", key: text })).resolves.toMatchObject({ text, source: "local" });
  }
  expect(calls().map(call => call.key)).toEqual(["stall", "oversize"]);
});

it("serializes concurrent saves and reuses the first external ID for the second", async () => {
  fake();
  expect((await f.cli("set", "notesCommand", command())).exitCode).toBe(0);
  await Promise.all([f.call(keeper, { ...note, text: "slow revision" }), f.call(keeper, { ...note, text: "later revision" })]);
  expect(calls()).toMatchObject([{ text: "slow revision" }, { text: "later revision", externalId: "external-1" }]);
  expect(calls()[0]).not.toHaveProperty("externalId");
  await f.cli("set", "notesCommand", "");
  await expect(f.call(keeper, { action: "read", key: note.key })).resolves.toMatchObject({ text: "later revision" });
});

it("protects notes from ambiguous worker names already in the database", async () => {
  await f.call(keeper, note);
  f.db.prepare("UPDATE workers SET name = 'KEEPER' WHERE thread_id = ?").run(worker);
  await expect(f.call(worker, { ...note, text: "Not the Keeper" })).rejects.toThrow(/reserved/i);
  f.db.prepare("UPDATE workers SET name = 'Birch' WHERE thread_id = ?").run(worker);
  insertWorker(f.db, { questId: f.quest.questId, threadId: "thr_fixture_collision", job: "ranger", name: "bIRCH", family: "fixture", brief: "Read" });
  await expect(f.call(worker, note)).rejects.toThrow(/unique worker name/i);
  await expect(f.call(keeper, { action: "read", key: note.key })).resolves.toMatchObject({ text: note.text });
});

it("uses the configured plan-note limit and permits removing notes after lowering it", async () => {
  const plan = (input: object) => f.harness.behavior.callAgentTool("tavern_plan", { section: "notes", ...input }, { threadId: keeper });
  expect((await f.cli("set", "planNotesBytes", "3")).exitCode).toBe(0);
  await expect(plan({ basedOn: 0, id: "one", text: "éé" })).rejects.toThrow(/3 bytes/);
  await plan({ basedOn: 0, id: "one", text: "abc" });
  expect((await f.cli("set", "planNotesBytes", "1")).exitCode).toBe(0);
  await expect(plan({ basedOn: 1, id: "one", remove: true })).resolves.toBeDefined();
});

it("keeps working-state notes off client surfaces without hiding them from the Keeper", async () => {
  const { quest, call, harness } = f;
  const input = { action: "save", key: "working-state.reviews", title: "Review baseline", kind: "scratch", text: "open=24 inbox=0" };
  await expect(call(keeper, { ...input, kind: "finding" })).rejects.toThrow(/status or scratch/);
  await call(keeper, input);
  await expect(call(keeper, { action: "read", key: input.key })).resolves.toMatchObject({ text: input.text });
  await expect(harness.behavior.callRpc("notes.list", { questId: quest.questId })).resolves.toMatchObject({ notes: [] });
  await expect(harness.behavior.callRpc("notes.read", { questId: quest.questId, key: input.key, owner: "keeper" })).rejects.toThrow(/Note not found/);
});

it("saves the user-approved close summary in the Keeper's status note", async () => {
  await f.harness.behavior.callRpc("quest.close", { questId: f.quest.questId, summary: "Checked all fixtures", notDone: "Nothing", doneWhen: [] });
  await expect(f.harness.behavior.callRpc("notes.read", { ...ref(), key: "close" })).resolves.toMatchObject({ text: "Checked all fixtures" });
  await expect(f.harness.behavior.callRpc("notes.list", { questId: f.quest.questId })).resolves.toMatchObject({ notes: [{ key: "close", kind: "status", owner: "keeper" }] });
});

it("can disable saving close notes", async () => {
  expect((await f.cli("set", "saveCloseSummaryAsNote", "false")).exitCode).toBe(0);
  await f.harness.behavior.callRpc("quest.close", { questId: f.quest.questId, summary: "Checked all fixtures", notDone: "Nothing", doneWhen: [] });
  await expect(f.harness.behavior.callRpc("notes.list", { questId: f.quest.questId })).resolves.toMatchObject({ notes: [] });
});
