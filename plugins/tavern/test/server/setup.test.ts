import { createFakePluginHost, makeMessageDispatchHookContext, makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { deriveQuestName, questSlug } from "../../src/core/quest-name.ts";
import { MIGRATIONS } from "../../src/store/schema.ts";
import { setupStatus } from "../../src/store/setup.ts";
import { createQuest } from "../../src/store/quests.ts";
import { createSetupHolds } from "../../src/server/guard/setup-holds.ts";
import { claimGrant, grantDirectory, recordGuardCall } from "../../src/guard/grants-file.ts";
import { matchCommand } from "../../src/core/matcher.ts";
import { isHeld } from "../../src/core/held-acts.ts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

async function fixture(run: (f: ReturnType<typeof createFakePluginHost> & {
  db: ReturnType<typeof registerTavern>;
}) => Promise<void>) {
  const fake = createFakePluginHost({
    pluginId: TAVERN.pluginId, agentSkillIds: ["journal", "tavern-settings", "tavern-setup"],
    experimental_callHostRpc: async () => null,
  });
  try {
    const db = registerTavern(fake.bb, TAVERN);
    await run({ ...fake, db });
  } finally { await fake.harness.lifecycle.dispose(); }
}

const plain = "[quests]\nhouseRules = 'Use the notes tool.'";
const trust = "[approvals]\nalwaysAsk = 'production, credential, send'";
const actor = { threadId: "thr_setup" };

it("starts a single visible setup thread in Personal, binds before the Pi turn and reuses recent or active runs", async () => fixture(async ({ bb, db, harness }) => {
  harness.sdk.stub("projects.list", async () => [{ id: "proj_other", kind: "project" }, { id: "proj_personal", kind: "personal" }] as never);
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_main" }) as never);
  let thread = makeThreadResponse({ id: actor.threadId, projectId: "proj_personal", providerId: "pi", status: "pending", originPluginId: "tavern" });
  harness.sdk.stub("threads.get", async () => thread);
  const spawn = vi.fn(async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
    expect(input).toMatchObject({ projectId: "proj_personal", providerId: "pi", visibility: "visible",
      prompt: "Set up Tavern for me for the first time. Use the tavern-setup skill you were given. Show me the settings preview, and apply it only after I approve." });
    expect(input).not.toHaveProperty("model");
    expect(input).not.toHaveProperty("reasoningLevel");
    const dispatch = harness.inspection.registrations.hooks["message.dispatch"]!;
    expect(await dispatch(makeMessageDispatchHookContext({
      thread, attempt: "start-turn", requestedExecution: { providerId: "pi" },
      experimental_submission: input.pluginSubmission!,
    }))).toEqual({ action: "proceed" });
    expect(harness.inspection.experimental_hostRpcCalls.some(call => call.method === "installGuard")).toBe(true);
    return thread;
  });
  harness.sdk.stub("threads.spawn", spawn);
  expect(setupStatus(db)).toMatchObject({ state: "not-started", threadId: null });
  expect(spawn).not.toHaveBeenCalled();
  await expect(harness.behavior.callRpc("setup.start", {}, { experimental_caller: { kind: "plugin", pluginId: "other" } }))
    .rejects.toThrow(/only you/i);
  await expect(harness.behavior.callRpc("setup.status", {}, { experimental_caller: { kind: "plugin", pluginId: "other" } }))
    .rejects.toThrow(/only you/i);
  await expect(harness.behavior.callRpc("setup.notNow", {}, { experimental_caller: { kind: "plugin", pluginId: "other" } }))
    .rejects.toThrow(/only you/i);
  expect((await harness.behavior.runCli(["setup", "start"], actor)).exitCode).toBe(1);
  const launch = () => harness.behavior.callRpc("setup.start", {});
  expect(await Promise.all([launch(), launch()])).toEqual([{ threadId: thread.id }, { threadId: thread.id }]);
  thread = { ...thread, status: "idle" };
  expect(await launch()).toEqual({ threadId: thread.id });
  db.prepare("UPDATE setup_threads SET started_at = 0").run();
  thread = { ...thread, status: "active" };
  expect(await launch()).toEqual({ threadId: thread.id });
  expect(spawn).toHaveBeenCalledOnce();
  await harness.behavior.runCli(["settings", "set", "setupReuseMinutes=1"]);
  db.prepare("UPDATE setup_threads SET started_at = ?").run(Date.now() - 90_000);
  thread = { ...thread, id: "thr_second_setup", status: "pending" };
  harness.sdk.stub("threads.get", async ({ threadId }) => threadId === actor.threadId
    ? { ...thread, id: actor.threadId, status: "idle", runtime: { ...thread.runtime, displayStatus: "idle" } } : thread);
  expect(await launch()).toEqual({ threadId: thread.id });
  expect(spawn).toHaveBeenCalledTimes(2);
  const role = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread }));
  expect(role.tools.map(({ name }) => name)).toEqual(["journal"]);
  expect(role.skills).toEqual(expect.arrayContaining(["journal", "tavern-settings", "tavern-setup"]));
  expect(setupStatus(db)).toMatchObject({ state: "in-progress", threadId: thread.id });
}));

it("sets up the same user-only hold for children and grandchildren of setup", async () => fixture(async ({ bb, db, harness }) => {
  db.prepare("INSERT INTO setup_threads (thread_id, started_at) VALUES (?, ?)").run(actor.threadId, 10);
  const child = makeThreadResponse({ id: "thr_child_setup", parentThreadId: actor.threadId, providerId: "pi" });
  const grandchild = makeThreadResponse({ id: "thr_grandchild_setup", parentThreadId: child.id, providerId: "pi" });
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_main" }) as never);
  harness.sdk.stub("threads.get", async ({ threadId }) => threadId === child.id ? child : grandchild);
  const dispatch = harness.inspection.registrations.hooks["message.dispatch"]!;
  expect(await dispatch(makeMessageDispatchHookContext({ thread: grandchild, attempt: "start-turn",
    requestedExecution: { providerId: "pi" } }))).toEqual({ action: "proceed" });
  const entries = await harness.behavior.resolveProviderEnv("pi", { threadId: grandchild.id, projectId: grandchild.projectId, hostId: "host_main" });
  expect(entries).toContainEqual(expect.objectContaining({ name: TAVERN.guardVariable + "_SETUP", value: "1" }));

  const dataDir = join(bb.server.experimental_dataDir, "plugins", "tavern");
  const match = matchCommand("gh pr merge 123", { cwd: "/tmp", holdForgeMerges: true });
  if (!isHeld(match)) throw new Error("Expected a merge hold.");
  const dir = grantDirectory(dataDir, grandchild.id);
  const id = randomUUID();
  recordGuardCall(dir, { threadId: grandchild.id, match, decision: "held", recordId: id, at: Date.now() }, undefined, true);
  const holds = createSetupHolds(db, dataDir, { opened: vi.fn(), changed: vi.fn(), warn: console.warn });
  holds.sweep();
  expect(holds.card(grandchild.id)).toMatchObject({ id });
  expect(holds.card(actor.threadId)).toBeNull();
  expect(holds.answer(grandchild.id, id, true)).toEqual({ approved: true });
  expect(claimGrant(dir, grandchild.id, match.act.digest)).toBe(id);
}));

it("hides setup only after a successful setup write, a confirmed setup import or an explicit user import", async () => fixture(async ({ db, harness }) => {
  db.prepare("INSERT INTO setup_threads (thread_id, started_at) VALUES (?, ?)").run(actor.threadId, 10);
  await harness.behavior.callRpc("setup.notNow", {});
  expect(setupStatus(db)).toMatchObject({ state: "not-now" });
  const importFrom = (toml: string, apply: boolean, ctx = actor) =>
    harness.behavior.runCli(["settings", "import", "--toml", toml, ...(apply ? ["--apply"] : [])], ctx);
  await importFrom(plain, false);
  expect(setupStatus(db).state).toBe("not-now");
  await importFrom(plain, true, { threadId: "thr_other" });
  expect(setupStatus(db).state).toBe("not-now");
  const request = JSON.parse((await importFrom(trust, true)).stdout!);
  expect(request.applied).toBe(false);
  expect(setupStatus(db).state).toBe("not-now");
  await harness.behavior.callRpc("settings.answer", { id: request.confirmation, version: 1, answer: { action: "approve" } });
  expect(setupStatus(db)).toMatchObject({ state: "done", method: "confirmation" });
  await harness.behavior.callRpc("setup.notNow", {});
  expect(setupStatus(db).state).toBe("done");
}));

it("does not serialize setup state in TOML; an explicit user import can finish setup", async () => fixture(async ({ harness, db }) => {
  const { changed } = await harness.behavior.callRpc("settings.preview", { toml: plain }) as { changed: unknown[] };
  expect(setupStatus(db).state).toBe("not-started");
  await harness.behavior.callRpc("settings.import", { toml: plain, expected: changed });
  expect(setupStatus(db)).toMatchObject({ state: "done", method: "import" });
  const exported = await harness.behavior.callRpc("settings.export", { all: true });
  expect(exported).toMatch(/\[setup\][\s\S]*setupReuseMinutes = 2/);
  expect(exported).not.toMatch(/in-progress|not-started|threadId/);
}));

it("marks a directly applied setup-thread change done, but not a no-op", async () => fixture(async ({ db, harness }) => {
  db.prepare("INSERT INTO setup_threads (thread_id, started_at) VALUES (?, ?)").run(actor.threadId, 10);
  await harness.behavior.runCli(["settings", "reset", "houseRules"], actor);
  expect(setupStatus(db).state).toBe("not-started");
  await harness.behavior.runCli(["settings", "set", "houseRules=Use the notes tool."], actor);
  expect(setupStatus(db)).toMatchObject({ state: "done", method: "settings" });
}));

it("a setup hold opens only in setup, even with a home Keeper, and its grant is exact and single use", async () => fixture(async ({ bb, db }) => {
  createQuest(db, { kind: "home", title: "Home", shortName: "home", mandate: "Route goals",
    keeper: { name: "Ash", threadId: "thr_home" } }, 0);
  db.prepare("INSERT INTO setup_threads (thread_id, started_at) VALUES (?, ?)").run(actor.threadId, 10);
  const dataDir = join(bb.server.experimental_dataDir, "plugins", "tavern");
  const match = matchCommand("gh pr merge 123", { cwd: "/tmp", holdForgeMerges: true });
  if (!isHeld(match)) throw new Error("Expected a merge hold.");
  const dir = grantDirectory(dataDir, actor.threadId);
  const id = randomUUID();
  recordGuardCall(dir, { threadId: actor.threadId, match, decision: "held", recordId: id, at: Date.now() }, undefined, true);
  const opened = vi.fn();
  const changed = vi.fn();
  const holds = createSetupHolds(db, dataDir, { opened, changed, warn: console.warn });
  holds.sweep();
  expect(opened).toHaveBeenCalledExactlyOnceWith(actor.threadId);
  expect(holds.card("thr_home")).toBeNull();
  expect(holds.card(actor.threadId)).toMatchObject({ id, kind: "merge", command: "gh pr merge 123" });
  expect(claimGrant(dir, actor.threadId, match.act.digest)).toBeUndefined();
  expect(() => holds.answer("thr_home", id, true)).toThrow(/no longer open/i);
  expect(holds.answer(actor.threadId, id, true)).toEqual({ approved: true });
  expect(claimGrant(dir, actor.threadId, "0".repeat(64))).toBeUndefined();
  expect(claimGrant(dir, actor.threadId, match.act.digest)).toBe(id);
  expect(claimGrant(dir, actor.threadId, match.act.digest)).toBeUndefined();
  expect(() => holds.answer(actor.threadId, id, true)).toThrow(/no longer open/i);
}));

it("on upgrade pins only omitted nonblank defaults once, leaving fresh defaults and existing overrides alone", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    const db = bb.storage.database();
    db.function("tavern_derive_quest_name", deriveQuestName);
    db.function("tavern_quest_slug", questSlug);
    bb.storage.migrate(db, [...MIGRATIONS.slice(0, 42)]);
    db.prepare("INSERT INTO settings_migrated VALUES (1)").run();
    db.prepare("INSERT INTO settings_values VALUES ('smithModel', ?), ('wardenReasoning', ?)").run('"fixture/smith"', '""');
    registerTavern(bb, TAVERN);
    const get = async (key: string) => JSON.parse((await harness.behavior.runCli(["settings", "get", key])).stdout!);
    expect(await get("smithModel")).toBe("fixture/smith");
    expect(await get("wardenReasoning")).toBe("");
    expect(await get("rangerReasoning")).toBe("high");
    expect(await get("smithReasoning")).toBe("xhigh");
    expect(await get("wardenModel")).not.toBe("");
    expect(await get("keeperModel")).toBe("");
    expect(await get("wandererModel")).toBe("");
    expect((await harness.behavior.runCli(["settings", "reset", "rangerReasoning"])).exitCode).toBe(0);
    await harness.lifecycle.reload(bb => { registerTavern(bb, TAVERN); });
    expect(await get("rangerReasoning")).toBe("");
  } finally { await harness.lifecycle.dispose(); }
  await fixture(async ({ harness }) => {
    const { stdout } = await harness.behavior.runCli(["settings", "list", "--json"]);
    const models = JSON.parse(stdout!).filter(({ key }: { key: string }) => /(?:Model|Reasoning)$/.test(key));
    expect(models).toHaveLength(10);
    expect(models.every(({ value, default: fallback }: { value: unknown; default: unknown }) => value === "" && fallback === "")).toBe(true);
  });
});
