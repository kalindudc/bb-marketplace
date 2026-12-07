import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { SETTINGS_CATALOG, SETTINGS_SECTIONS, defaultSettings, filterSettings, listSettings } from "../../src/core/settings.ts";
import { exportToml, previewToml } from "../../src/server/settings/toml.ts";

const actor = { threadId: "thr_agent" };
const host = () => createFakePluginHost({ pluginId: TAVERN.pluginId,
  sdk: { projects: { list: async () => [] }, environments: { list: async () => [] } } });
let h: ReturnType<typeof host>["harness"];
let db: ReturnType<typeof registerTavern>;
beforeEach(() => {
  const fake = host();
  h = fake.harness;
  db = registerTavern(fake.bb, TAVERN);
});
afterEach(async () => h.lifecycle.dispose());

const cli = (...args: string[]) => h.behavior.runCli(["settings", ...args]);
const rpc = (method: string, input: unknown) => h.behavior.callRpc(`settings.${method}`, input);
const get = async (key: string) => JSON.parse((await cli("get", key)).stdout!);

it("lists one validated catalog, grouped without BB's flat editor", async () => {
  const rows = JSON.parse((await cli("list", "--json")).stdout!);
  expect(rows.map(({ schema, ...row }: { schema: unknown }) => row)).toEqual(listSettings(defaultSettings()));
  expect(rows.find((row: { key: string }) => row.key === "askTextBytes").schema).toMatchObject({ type: "integer", minimum: 100 });
  expect(rows.find((row: { key: string }) => row.key === "defaultJob").schema).toMatchObject({ enum: ["none", "keeper"] });
  expect(rows).toHaveLength(Object.keys(SETTINGS_CATALOG).length);
  for (const row of rows) expect(SETTINGS_SECTIONS).toHaveProperty(row.section);
  expect(h.inspection.registrations.settingsDescriptors).toEqual({});
  expect(rows.find((row: { key: string }) => row.key === "alwaysAsk")).toMatchObject({ requiresConfirmation: true });
  for (const key of ["ravenAck", "shortestTickMinutes", "probeIntervalMinutes"]) {
    expect(rows.find((row: { key: string }) => row.key === key)).toMatchObject({ requiresConfirmation: true });
  }
  for (const key of ["notifyOn", "quietHours"]) expect(rows.find((row: { key: string }) => row.key === key)).toMatchObject({ requiresConfirmation: false });
});

it("searches label, help, key and section, and intersects with changed-only", () => {
  for (const [term, key, section, value] of [
    ["charter size", "outpostCharterBytes", "outposts", 2048],
    ["invalid or unsuccessful", "probeFailureRuns", "outposts", 2],
    ["setupReuseMinutes", "setupReuseMinutes", "setup", 2],
  ] as const) {
    expect(filterSettings(listSettings(defaultSettings()), term, false)).toMatchObject([
      { key, section, value, requiresConfirmation: false },
    ]);
  }
  expect(filterSettings(listSettings(defaultSettings()), "ASK TEXT LIMIT", false).map(r => r.key)).toEqual(["askTextBytes"]);
  expect(filterSettings(listSettings(defaultSettings()), "idle quest without activity", false).map(r => r.key)).toEqual(["blockedMinutes"]);
  expect(filterSettings(listSettings(defaultSettings()), "standing reason length", false).map(r => r.key)).toEqual(["standingReasonBytes"]);
  expect(filterSettings(listSettings(defaultSettings()), "workerLongMinutes", false).map(r => r.key)).toEqual(["workerLongMinutes"]);
  expect(filterSettings(listSettings(defaultSettings()), "quests and keepers", false).map(r => r.key)).toContain("houseRules");
  expect(filterSettings(listSettings({ ...defaultSettings(), keeperModel: "demo" }), "model", true).map(r => r.key)).toEqual(["keeperModel"]);
});

it("exports stable flat tables and round-trips TOML strings, numbers, and comments", () => {
  const base = defaultSettings();
  const values = { ...base, keeperModel: "demo", houseRules: 'Say "hello" # é\\nAnother line', workersPerQuest: 5 };
  expect(exportToml(base)).toBe("# Tavern settings\n");
  const sparse = exportToml(values);
  expect(sparse).toBe('# Tavern settings\n\n[quests]\nkeeperModel = "demo"\nhouseRules = "Say \\"hello\\" # é\\\\nAnother line"\n\n[workers]\nworkersPerQuest = 5\n');
  expect(exportToml(values)).toBe(sparse);
  const all = exportToml(values, true);
  expect(all).toContain("# Always ask me\n");
  const preview = previewToml(all, base);
  expect(preview.changed.map(({ key, after }) => [key, after])).toEqual([
    ["keeperModel", values.keeperModel], ["houseRules", values.houseRules], ["workersPerQuest", values.workersPerQuest],
  ]);
  expect(preview.unchanged).toHaveLength(Object.keys(SETTINGS_CATALOG).length - 3);
  expect(preview.invalid).toEqual([]);
  expect(preview.unknown).toEqual([]);
});

it("round-trips adapter lists and keeps all three trust settings off disk until approval", async () => {
  const source = '[[forges.profiles]]\nid = "extra"\nkind = "command"\nprogram = "fixture"\nsends = ["comment"]\n'
    + '[[approvals.sendCommands]]\nprefix = "chat send"\n[[approvals.sendTools]]\npattern = "chat_send"\n';
  const result = await h.behavior.runCli(["settings", "import", "--toml", source, "--apply"], actor);
  const { confirmation, changed } = JSON.parse(result.stdout!);
  expect(confirmation).toBeTypeOf("string");
  expect(await get("forgeProfiles")).toEqual([]);
  expect(await get("sendCommands")).toEqual([]);
  expect(await get("sendTools")).toEqual([]);
  await rpc("answer", { id: confirmation, version: 1, answer: { action: "approve" } });
  const exported = (await cli("export")).stdout!;
  expect(exported).toContain("[[forges.profiles]]");
  expect(exported).toContain("[[approvals.sendCommands]]");
  expect(previewToml(exported, defaultSettings()).changed).toEqual(expect.arrayContaining(changed));
  const current = JSON.parse((await cli("get", "forgeProfiles")).stdout!);
  await expect(rpc("write", { key: "forgeProfiles", before: current, value: [] })).resolves.toBeDefined();
  expect(await get("forgeProfiles")).toEqual([]);
});

it("previews an import, reports unknown and invalid keys, and never partially applies an invalid import", async () => {
  const bad = '[workers]\nworkersPerQuest = -2\nworkerLongMinutes = 4\nunknown = true';
  const { stdout, exitCode } = await cli("import", "--toml", bad, "--apply");
  expect(exitCode).toBe(1);
  expect(JSON.parse(stdout!)).toMatchObject({ changed: [{ key: "workerLongMinutes", after: 4 }],
    invalid: [{ key: "workers.workersPerQuest" }], unknown: ["workers.unknown"] });
  const malformed = await cli("import", "--toml", "[workers", "--apply");
  expect(malformed.exitCode).toBe(1);
  expect(JSON.parse(malformed.stdout!).invalid).not.toEqual([]);
  expect(await get("workerLongMinutes")).toBe(60);
  const valid = '[workers]\nworkerLongMinutes = 4';
  expect((await cli("import", "--toml", valid)).exitCode).toBe(0);
  expect(await get("workerLongMinutes")).toBe(60);
  expect((await cli("import", "--toml", valid, "--apply")).exitCode).toBe(0);
  expect(await get("workerLongMinutes")).toBe(4);
});

it("accepts names from an agent without confirmation and round trips string lists through TOML", async () => {
  const result = await h.behavior.runCli(["settings", "set", 'smithNames=["Ash","Brook"]'], actor);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout!)).toMatchObject({ confirmation: null, changed: [{ key: "smithNames", after: ["Ash", "Brook"] }] });
  const source = (await cli("export")).stdout!;
  expect(source).toMatch(/\[names\]\nsmith = \[\s*"Ash",\s*"Brook"\s*\]/);
  await cli("reset", "smithNames");
  expect((await cli("import", "--toml", source, "--apply")).exitCode).toBe(0);
  expect(await get("smithNames")).toEqual(["Ash", "Brook"]);
});

it("refuses empty lists, unsupported characters, duplicate names and names beyond the configured length", async () => {
  for (const [input, error] of [
    [[], /keep at least one name/i],
    [["Ash", "ash"], /ignoring case/i],
    [["Ash!"], /letters, numbers/i],
    [["  "], /enter a name/i],
    [["a".repeat(25)], /24 characters/i],
  ] as const) {
    const response = await cli("set", `smithNames=${JSON.stringify(input)}`);
    expect(response.exitCode).toBe(1);
    expect(response.stderr).toMatch(error);
  }
  const long = "é".repeat(25);
  expect((await cli("set", "nameLength=25", `smithNames=${JSON.stringify([long])}`)).exitCode).toBe(0);
  expect(await get("smithNames")).toEqual([long]);
  const toml = "[names]\nnameLength = 24";
  expect(await rpc("preview", { toml })).toMatchObject({ invalid: [{ key: "names.smith", message: expect.stringMatching(/24 characters/) }] });
  expect((await cli("set", "nameLength=24")).stderr).toMatch(/smithNames.*24 characters/);
  expect(await get("nameLength")).toBe(25);
});

it("only applies the exact UI preview and never overwrites a newer change", async () => {
  const toml = "[quests]\nkeeperModel = 'demo'\nkeeperReasoning = 'high'";
  const { changed } = await rpc("preview", { toml }) as { changed: unknown[] };
  await expect(rpc("import", { toml: "[quests]\nkeeperModel = 'demo'", expected: changed })).rejects.toThrow(/Review them again/);
  await expect(rpc("write", { key: "keeperReasoning", before: "", value: "low" })).resolves.toBeDefined();
  await expect(rpc("import", { toml, expected: changed })).rejects.toThrow(/Review them again/);
  expect(await get("keeperModel")).toBe("");
  expect(await get("keeperReasoning")).toBe("low");
});

it("saves a model, reasoning and another edit in one history entry, without changing TOML", async () => {
  const changes = [
    { key: "keeperModel", before: "", after: "fixture/model" },
    { key: "keeperReasoning", before: "", after: "high" },
    { key: "workersPerQuest", before: 20, after: 8 },
  ];
  await expect(rpc("writeDraft", { changes })).resolves.toEqual({ changed: changes, confirmation: null });
  expect(await rpc("history", {})).toMatchObject({ rows: [{ ...changes[0], additionalChanges: changes.slice(1) }] });
  const toml = await rpc("export", { all: false });
  expect(toml).toBe('# Tavern settings\n\n[quests]\nkeeperModel = "fixture/model"\nkeeperReasoning = "high"\n\n[workers]\nworkersPerQuest = 8\n');
  expect(await rpc("preview", { toml })).toMatchObject({ changed: [], unchanged: changes.map(row => row.key) });
  await rpc("writeDraft", { changes: changes.slice(0, 2).map(({ key, before, after }) => ({ key, before: after, after: before })) });
  expect(await get("keeperModel")).toBe("");
  expect(await get("keeperReasoning")).toBe("");
  expect(await get("workersPerQuest")).toBe(8);
  expect(await rpc("history", {})).toMatchObject({ rows: [
    { key: "keeperModel", after: "", additionalChanges: [{ key: "keeperReasoning", after: "" }] }, {},
  ] });
});

it("requires confirmation for a trust edit and refuses a stale draft without saving the other keys", async () => {
  const changes = [
    { key: "alwaysAsk", before: defaultSettings().alwaysAsk, after: "merge" },
    { key: "keeperModel", before: "", after: "fixture/model" },
    { key: "keeperReasoning", before: "", after: "" },
  ];
  await rpc("write", { key: "keeperReasoning", before: "", value: "low" });
  await expect(rpc("writeDraft", { changes })).rejects.toThrow(/changed since/);
  expect(await get("alwaysAsk")).toBe(defaultSettings().alwaysAsk);
  const { confirmation } = await rpc("writeDraft", { changes: changes.slice(0, 2) }) as { confirmation: string };
  expect(await get("keeperModel")).toBe("");
  await rpc("answer", { id: confirmation, version: 1, answer: { action: "approve" } });
  expect(await get("alwaysAsk")).toBe("merge");
  expect(await get("keeperModel")).toBe("fixture/model");
});

it("saves typed trust lists with structurally equal snapshots and groups the history", async () => {
  const initial = [{ prefix: "fixture send", targetFlags: ["--to"] }];
  await rpc("write", { key: "sendCommands", before: [], value: initial });
  const changes = [
    { key: "sendCommands", before: [{ targetFlags: ["--to"], prefix: "fixture send" }], after: [] },
    { key: "sendTools", before: [], after: [{ pattern: "fixture_send" }] },
    { key: "forgeProfiles", before: [], after: [{ enabled: false, id: "gitlab" }] },
  ];
  const { confirmation } = await rpc("writeDraft", { changes }) as { confirmation: string };
  expect(await get("sendCommands")).toEqual(initial);
  await rpc("answer", { id: confirmation, version: 1, answer: { action: "approve" } });
  expect(await get("sendCommands")).toEqual([]);
  expect(await get("sendTools")).toEqual(changes[1].after);
  expect(await get("forgeProfiles")).toEqual(changes[2].after);
  await rpc("writeDraft", { changes: [{ key: "forgeProfiles", before: [{ id: "gitlab", enabled: false }],
    after: [{ enabled: false, id: "gitlab" }] }] });
  expect(await rpc("history", {})).toMatchObject({ rows: [
    { key: "sendCommands", after: [], confirmed: true, additionalChanges: changes.slice(1) },
    { key: "sendCommands", after: initial },
  ] });
});

it("maps the obvious 0.4.0 names but reports unmappable entries", () => {
  const preview = previewToml('tavern_settings_format = 1\n[keepers]\nalways_ask = ["merge", "credential"]\n[classes.keeper]\nmodel = "demo"\n[removed]\nknob = 1', defaultSettings());
  expect(preview.changed.map(({ key, after }) => [key, after])).toEqual([["alwaysAsk", "merge, credential"], ["keeperModel", "demo"]]);
  expect(preview.unknown).toEqual(["removed.knob"]);
});

it("attributes ordinary agent changes and user resets, with before, after and timestamp", async () => {
  const set = await h.behavior.runCli(["settings", "set", "keeperModel=fixture", "workerLongMinutes=4"], actor);
  expect(set.exitCode).toBe(0);
  expect(await get("keeperModel")).toBe("fixture");
  expect(await rpc("history", {})).toMatchObject({ rows: [
    { key: "workerLongMinutes", threadId: actor.threadId, before: 60, after: 4, at: expect.any(Number) },
    { key: "keeperModel", threadId: actor.threadId, before: "", after: "fixture", at: expect.any(Number) },
  ] });
  expect((await cli("reset", "keeperModel")).exitCode).toBe(0);
  expect(await get("keeperModel")).toBe("");
  expect(await rpc("history", {})).toMatchObject({ rows: [{ key: "keeperModel", threadId: null, before: "fixture", after: "" }, {}, {}] });
});

it("holds the whole agent batch on one card, accepts only the client answer and attributes the approved write", async () => {
  const call = await h.behavior.runCli(["settings", "set", "alwaysAsk=merge", "keeperModel=fixture"], actor);
  expect(call.exitCode).toBe(0);
  const [card] = await rpc("pending", { threadId: actor.threadId }) as { id: string; version: number; threadId: string }[];
  expect(card).toMatchObject({ id: JSON.parse(call.stdout!).confirmation, version: 1, threadId: actor.threadId });
  expect(await rpc("pending", {})).toEqual([card]);
  expect(await rpc("pending", { threadId: "thr_other" })).toEqual([]);
  expect(await get("alwaysAsk")).toBe(defaultSettings().alwaysAsk);
  expect(await get("keeperModel")).toBe("");
  const answer = { id: card.id, version: card.version, answer: { action: "approve" } };
  await expect(h.behavior.callRpc("settings.answer", answer, { experimental_caller: { kind: "plugin", pluginId: "fixture" } })).rejects.toThrow(/client/);
  expect(await get("alwaysAsk")).toBe(defaultSettings().alwaysAsk);
  await rpc("answer", answer);
  expect(await get("alwaysAsk")).toBe("merge");
  expect(await get("keeperModel")).toBe("fixture");
  expect(await rpc("pending", {})).toEqual([]);
  expect(await rpc("history", {})).toMatchObject({ rows: [{ threadId: actor.threadId, confirmed: true }, { threadId: actor.threadId, confirmed: true }] });
  await expect(rpc("answer", answer)).rejects.toThrow(/no longer pending/);
});

it("supersedes the same thread’s card and publishes one replacement to all three surfaces", async () => {
  const command = (...args: string[]) => h.behavior.runCli(["settings", ...args], actor);
  const first = JSON.parse((await command("set", "alwaysAsk=merge", "workerLongMinutes=4")).stdout!).confirmation;
  db.prepare("UPDATE settings_pending SET message_id = ? WHERE id = ?").run("fixture-message", first);
  db.prepare("INSERT INTO settings_pending SELECT '816984d5-2a85-4b56-8b4b-fcf0e4b90e54', thread_id, at, changes, 'legacy-message' FROM settings_pending WHERE id = ?").run(first);
  expect(await rpc("pending", {})).toHaveLength(2);
  const second = JSON.parse((await command("import", "--toml", '[approvals]\nalwaysAsk = "send"', "--apply")).stdout!).confirmation;
  expect(second).not.toBe(first);
  const pending = await rpc("pending", {});
  expect(pending).toMatchObject([{ id: second, changes: [{ key: "alwaysAsk", after: "send" }] }]);
  expect(await h.behavior.callRpc("needs.list", {})).toMatchObject({ count: 1, queue: [{ kind: "settings", item: { id: second } }] });
  expect(await h.behavior.callRpc("thread.decisions", actor)).toMatchObject([{ kind: "settings", item: { id: second } }]);
  expect(await h.behavior.callRpc("thread.receipts", actor)).toMatchObject([
    { messageId: "fixture-message", label: expect.stringMatching(/withdrawn/) },
    { messageId: "legacy-message", label: expect.stringMatching(/withdrawn/) },
  ]);
  await expect(rpc("answer", { id: first, version: 1, answer: { action: "approve" } })).rejects.toThrow(/no longer pending/);
  await rpc("answer", { id: second, version: 1, answer: { action: "approve" } });
  expect(await get("workerLongMinutes")).toBe(60);
  expect(await get("alwaysAsk")).toBe("send");
});

it("refuses another requesting thread from settings set and import without applying any settings", async () => {
  await h.behavior.runCli(["settings", "set", "alwaysAsk=merge"], actor);
  for (const args of [["set", "alwaysAsk=send"], ["import", "--toml", '[approvals]\nalwaysAsk = "send"', "--apply"]]) {
    const { exitCode, stderr } = await h.behavior.runCli(["settings", ...args], { threadId: "thr_other" });
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/thr_agent.*apply or decline/);
  }
  expect(await rpc("pending", {})).toMatchObject([{ threadId: actor.threadId }]);
  expect(await get("alwaysAsk")).toBe(defaultSettings().alwaysAsk);
});

it("reserves the shared confirmation for a user draft until it is declined", async () => {
  const changes = [{ key: "alwaysAsk", before: defaultSettings().alwaysAsk, after: "merge" }];
  const { confirmation } = await rpc("writeDraft", { changes }) as { confirmation: string };
  expect(await rpc("pending", {})).toMatchObject([{ id: confirmation, threadId: null, changes }]);
  expect(await h.behavior.callRpc("needs.list", {})).toMatchObject({ count: 1, queue: [{ kind: "settings", item: { id: confirmation } }] });
  const refused = await h.behavior.runCli(["settings", "set", "alwaysAsk=send"], actor);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr).toMatch(/waiting.*apply or decline/);
  await rpc("answer", { id: confirmation, version: 1, answer: { action: "decline" } });
  expect(await get("alwaysAsk")).toBe(defaultSettings().alwaysAsk);
  expect((await h.behavior.runCli(["settings", "set", "alwaysAsk=send"], actor)).exitCode).toBe(0);
});

it("lets the requesting agent withdraw one card but not someone else’s or a user draft", async () => {
  const first = JSON.parse((await h.behavior.runCli(["settings", "set", "alwaysAsk=merge"], actor)).stdout!).confirmation;
  db.prepare("UPDATE settings_pending SET message_id = 'fixture-message' WHERE id = ?").run(first);
  const withdraw = (id: string, threadId?: string) => h.behavior.runCli(["settings", "withdraw", id], threadId ? { threadId } : {});
  expect((await withdraw(first, "thr_other")).stderr).toMatch(/own thread/);
  expect((await withdraw(first)).exitCode).toBe(1);
  expect((await withdraw(first, actor.threadId)).exitCode).toBe(0);
  expect(await rpc("pending", {})).toEqual([]);
  expect(await h.behavior.callRpc("needs.list", {})).toMatchObject({ queue: [], count: 0 });
  expect(await h.behavior.callRpc("thread.decisions", actor)).toEqual([]);
  expect(await h.behavior.callRpc("thread.receipts", actor)).toMatchObject([{ messageId: "fixture-message", label: "Settings changes withdrawn" }]);
  expect(await get("alwaysAsk")).toBe(defaultSettings().alwaysAsk);
  const { confirmation } = await rpc("writeDraft", { changes: [{ key: "alwaysAsk", before: defaultSettings().alwaysAsk, after: "merge" }] }) as { confirmation: string };
  expect((await withdraw(confirmation, actor.threadId)).stderr).toMatch(/own thread/);
  expect(await rpc("pending", {})).toMatchObject([{ id: confirmation }]);
});

it("leaves old cards in place on reload and withdraws only the selected legacy card", async () => {
  const first = JSON.parse((await h.behavior.runCli(["settings", "set", "alwaysAsk=merge"], actor)).stdout!).confirmation;
  const older = "ef50c761-7d96-4345-b2c0-898c4e0172b1";
  db.prepare("INSERT INTO settings_pending SELECT ?, thread_id, at - 1, changes, NULL FROM settings_pending WHERE id = ?")
    .run(older, first);
  ({ harness: h } = await h.lifecycle.reload(bb => { db = registerTavern(bb, TAVERN); }));
  expect(await rpc("pending", {})).toMatchObject([{ id: older }, { id: first }]);
  expect((await h.behavior.runCli(["settings", "withdraw", older], actor)).exitCode).toBe(0);
  expect(await rpc("pending", {})).toMatchObject([{ id: first }]);
  expect(await get("alwaysAsk")).toBe(defaultSettings().alwaysAsk);
});

it("provides a matching home prefix for settings display without changing saved values", async () => {
  const path = join(homedir(), "fixture-raven");
  await h.behavior.runCli(["settings", "set", `ravenSource=${path}`], actor);
  expect(await rpc("pending", {})).toMatchObject([{
    homeDir: homedir().endsWith(sep) ? homedir() : homedir() + sep,
    changes: [{ key: "ravenSource", before: "", after: path }],
  }]);
  expect(await get("ravenSource")).toBe("");
});

it("declines or refuses a stale confirmation without applying, and applies the user's trust change at once", async () => {
  const ask = async () => {
    const set = await h.behavior.runCli(["settings", "import", "--toml", '[approvals]\nalwaysAsk = "merge"', "--apply"], actor);
    return { id: JSON.parse(set.stdout!).confirmation, version: 1 };
  };
  await rpc("answer", { ...await ask(), answer: { action: "decline" } });
  expect(await get("alwaysAsk")).toBe(defaultSettings().alwaysAsk);
  const stale = await ask();
  expect((await cli("set", "alwaysAsk=send")).exitCode).toBe(0);
  await expect(rpc("answer", { ...stale, answer: { action: "approve" } })).rejects.toThrow(/changed since/);
  expect(await get("alwaysAsk")).toBe("send");
  expect(await rpc("pending", {})).toEqual([]);
});

it("copies existing BB overrides once, without touching BB's rows or overwriting a later Tavern reset", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tavern-settings-"));
  const core = new DatabaseSync(join(dataDir, "bb.db"));
  core.exec("CREATE TABLE plugin_settings (plugin_id TEXT, key TEXT, value TEXT)");
  const insert = core.prepare("INSERT INTO plugin_settings VALUES (?, ?, ?)");
  insert.run("tavern", "keeperModel", '"legacy"');
  insert.run("tavern", "alwaysAsk", '""');
  insert.run("unrelated", "houseRules", '"not ours"');
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, dataDir });
  try {
    const db = registerTavern(bb, TAVERN);
    const read = async (key: string) => JSON.parse((await harness.behavior.runCli(["settings", "get", key])).stdout!);
    expect(await read("keeperModel")).toBe("legacy");
    expect(await read("alwaysAsk")).toBe("");
    expect(await read("houseRules")).toBe("");
    expect((await harness.behavior.runCli(["settings", "reset", "keeperModel"])).exitCode).toBe(0);
    expect(await read("keeperModel")).toBe("");
    expect(core.prepare("SELECT value FROM plugin_settings WHERE key = 'keeperModel'").get()?.value).toBe('"legacy"');
    expect(db.prepare("SELECT COUNT(*) AS count FROM settings_migrated").get()).toEqual({ count: 1 });
    await harness.lifecycle.reload(bb => { registerTavern(bb, TAVERN); });
    expect(await read("keeperModel")).toBe("");
    expect(await read("alwaysAsk")).toBe("");
  } finally {
    core.close();
    await harness.lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
