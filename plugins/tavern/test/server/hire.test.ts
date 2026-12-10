import {
  createFakePluginHost, makeMessageDispatchHookContext, makePluginAgentConfigurationContext, makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimGrant, grantDirectory, guardFenced, issueGrant } from "../../src/guard/grants-file.ts";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { WORKER_NAMES } from "../../src/core/names.ts";
import { resolveThreadIdentity } from "../../src/server/identity.ts";
import { createQuest } from "../../src/store/quests.ts";
import { setGlobalPause, setQuestHold } from "../../src/store/pause.ts";

it("uses the shared default pool, reserving former worker names only in their own quest", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, experimental_callHostRpc: async () => null });
  const db = registerTavern(bb, TAVERN);
  const keepers = ["thr_one", "thr_two"].map(id => makeThreadResponse({ id, providerId: "pi", projectId: "proj_test" }));
  const quests = keepers.map((thread, i) => createQuest(db, { kind: "quest", title: "Test",
    shortName: "test", mandate: "Test", keeper: { name: `Keeper ${i + 1}`, threadId: thread.id } }, 0));
  try {
    const addReleased = db.prepare(`INSERT INTO workers (thread_id, quest_id, job, name, model_family, state)
      VALUES (?, ?, 'smith', ?, 'test', 'released')`);
    WORKER_NAMES.forEach((name, i) => {
      if (i !== 1) addReleased.run(`old_one_${i}`, quests[0].questId, name.toLowerCase());
      if (i !== 0) addReleased.run(`old_two_${i}`, quests[1].questId, name);
    });
    harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_test" }));
    harness.sdk.stub("threads.get", async ({ threadId }) => keepers.find(thread => thread.id === threadId)!);
    let hires = 0;
    harness.sdk.stub("threads.spawn", async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
      const thread = makeThreadResponse({ id: `thr_hire${++hires}`, parentThreadId: input.parentThreadId!,
        providerId: "pi", projectId: input.projectId, originPluginId: TAVERN.pluginId });
      expect(await harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
        thread, attempt: "start-turn", requestedExecution: { providerId: "pi" },
        experimental_submission: { pluginId: TAVERN.pluginId, data: input.pluginSubmission!.data as string },
      }))).not.toMatchObject({ action: "reject" });
      return thread;
    });
    const hire = async (quest: number, job: string, name?: string) => JSON.parse(await harness.behavior.callAgentTool(
      "tavern_hire", { job, environment: "local", brief: "Check the fixture", ...(name && { name }) }, { threadId: keepers[quest].id },
    ) as string);
    expect(await hire(0, "ranger")).toMatchObject({ name: WORKER_NAMES[1] });
    expect(harness.inspection.sdk.callsTo("threads.spawn")).toMatchObject([[{ title: `${WORKER_NAMES[1]} · Check the fixture` }]]);
    expect(await hire(0, "smith")).toMatchObject({ name: `${WORKER_NAMES[0]} 2` });
    expect(await hire(1, "wanderer")).toMatchObject({ name: WORKER_NAMES[0] });
    expect(await hire(1, "warden", "Custom label")).toMatchObject({
      name: `${WORKER_NAMES[0]} 2`, note: "The supplied name was ignored. Tavern picks names from Settings.",
    });
    await expect(harness.behavior.callAgentTool("tavern_hire",
      { job: "ranger", brief: "Check", name: "Custom label", typo: true }, { threadId: keepers[0].id },
    )).rejects.toThrow(/typo/);
    expect((await harness.behavior.runCli(["settings", "set", 'rangerNames=["Keeper"]'])).exitCode).toBe(0);
    expect(await hire(1, "ranger")).toMatchObject({ name: "Keeper 2" });

    expect((await harness.behavior.runCli(["settings", "set",
      'smithNames=["Ember"]', 'rangerNames=["Brook"]', 'wardenNames=["Flint"]', 'wandererNames=["Breeze"]',
    ])).exitCode).toBe(0);
    for (const [job, name] of [["smith", "Ember"], ["ranger", "Brook"], ["warden", "Flint"], ["wanderer", "Breeze"]]) {
      expect(await hire(0, job)).toMatchObject({ name });
    }
    expect(await hire(0, "smith")).toMatchObject({ name: "Ember 2" });
    expect((await harness.behavior.runCli(["settings", "set", 'rangerNames=["Brook","Brook 2"]'])).exitCode).toBe(0);
    await harness.behavior.callRpc("settings.writeDraft", { changes: [
      { key: "workerLongMinutes", before: 60, after: 61 },
      { key: "rangerNames", before: ["Brook", "Brook 2"], after: ["Brook"] },
    ] });
    expect(await hire(0, "ranger")).toMatchObject({ name: "Brook 3" });
    expect((await harness.behavior.runCli(["settings", "set", 'rangerNames=["Brook","Brook 2"]'])).exitCode).toBe(0);
    expect(await hire(0, "ranger")).toMatchObject({ name: "Brook 2" });
    expect((await harness.behavior.runCli(["settings", "set", 'smithNames=["Drift"]'])).exitCode).toBe(0);
    expect(await hire(0, "smith")).toMatchObject({ name: "Drift" });
    expect(db.prepare("SELECT name FROM workers WHERE name = 'Ember'").pluck().get()).toBe("Ember");
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("binds each worker before guard setup, authorizes the Keeper only, and caps and releases workers", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tavern-hire-"));
  const { bb, harness } = createFakePluginHost({
    dataDir, pluginId: TAVERN.pluginId, agentSkillIds: ["journal", "worker", "tavern-settings"],
  });
  const db = registerTavern(bb, TAVERN);
  const keeper = makeThreadResponse({ id: "thr_keeper", providerId: "pi", projectId: "proj_test", environmentId: "env_parent" });
  const quest = createQuest(db, { kind: "quest", title: "Test", shortName: "test", mandate: "Test",
    keeper: { name: "Wren", threadId: keeper.id } }, 0);
  const worker = makeThreadResponse({ id: "thr_worker", parentThreadId: keeper.id, providerId: "pi",
    projectId: keeper.projectId, originPluginId: TAVERN.pluginId });
  const call = (tool: string, args: object, threadId = keeper.id) =>
    harness.behavior.callAgentTool(`tavern_${tool}`, args, { threadId });
  try {
    expect((await harness.behavior.runCli(["settings", "set", "workersPerQuest=1"])).exitCode).toBe(0);
    harness.sdk.stub("threads.stop", async () => ({ ok: true }) as never);
    harness.sdk.stub("threads.get", async ({ threadId }) => threadId === keeper.id ? keeper : worker);
    harness.sdk.stub("environments.get", async () => ({ hostId: "host_test", projectId: keeper.projectId }) as never);
    harness.sdk.stub("system.config", vi.fn(async () => {
      const bound = resolveThreadIdentity(db, worker.id);
      if (bound) expect(bound).toMatchObject({ job: "smith", questId: quest.questId });
      return { primaryHostId: "host_test" };
    }));
    const dispatch = (token: unknown) => harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread: worker, attempt: "start-turn", requestedExecution: { providerId: "pi" },
      experimental_submission: { pluginId: TAVERN.pluginId, data: token as string },
    }));
    expect(await dispatch("forged-worker")).toMatchObject({ action: "reject" });
    const kickoff = vi.fn(async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
      expect(input).toMatchObject({ parentThreadId: keeper.id, parentNotifications: "off",
        environment: { type: "host", hostId: "host_test", workspace: { type: "managed-worktree" } },
        prompt: expect.stringMatching(/^Make it[\s\S]+The station report[\s\S]+Two readings agree\.$/) });
      expect(input.prompt).not.toMatch(/(?:qst|thr)_/);
      expect(input).not.toHaveProperty("model");
      expect(input).not.toHaveProperty("reasoningLevel");
      expect(await dispatch(input.pluginSubmission!.data)).not.toMatchObject({ action: "reject", message: expect.stringContaining("bind") });
      expect(resolveThreadIdentity(db, worker.id)).toMatchObject({ job: "smith" });
      return worker;
    });
    harness.sdk.stub("threads.spawn", kickoff);
    await expect(call("hire", { job: "keeper", brief: "Invalid" })).rejects.toThrow();
    await expect(call("hire", { job: "smith", brief: "Make it" }, "thr_outside")).rejects.toThrow(/current Keeper/);
    await expect(call("hire", { job: "smith", brief: "é".repeat(4_001) })).rejects.toThrow(/8,000/);
    setGlobalPause(db, true);
    await expect(call("hire", { job: "smith", brief: "Make it" })).rejects.toThrow(/paused/);
    setGlobalPause(db, false);
    setQuestHold(db, quest.questId, true);
    await expect(call("hire", { job: "smith", brief: "Make it" })).rejects.toThrow(/paused/);
    expect(kickoff).not.toHaveBeenCalled();
    setQuestHold(db, quest.questId, false);
    await expect(call("hire", { job: "warden", environment: keeper.environmentId, brief: "Verify on your own checkout" })).rejects.toThrow(/maker.*checkout/);
    harness.sdk.stub("environments.get", async () => ({ hostId: "host_remote", projectId: keeper.projectId }) as never);
    await expect(call("hire", { job: "ranger", brief: "Read from a reused checkout" })).rejects.toThrow(/local guarded host/);
    expect(kickoff).not.toHaveBeenCalled();
    const { id } = JSON.parse(await call("report", { status: "done", summary: "The station report", evidence: "Two readings agree." }) as string);
    await expect(call("hire", { job: "smith", brief: "Make it", from: [crypto.randomUUID()] })).rejects.toThrow(/report IDs/);
    expect(await call("hire", { job: "smith", brief: "Make it", from: [id, id] })).toContain(worker.id);
    const hired = db.prepare("SELECT hired_at AS at, hired_by AS keeper, hired_by_revision AS revision FROM workers WHERE thread_id = ?").get(worker.id);
    expect(hired).toEqual({ at: expect.any(Number), keeper: keeper.id, revision: 1 });
    await expect(call("hire", { job: "smith", brief: "Another" })).rejects.toThrow(/cap/);
    expect(await call("ledger", {}, worker.id)).toContain("Make it");
    expect(await call("ledger", { section: "plan" }, worker.id)).toContain("Two readings agree.");
    await call("tell", { threadId: worker.id, message: "Follow up", from: [id] });
    expect(db.prepare("SELECT payload FROM outbox WHERE kind = 'tell'").pluck().get()).toContain("Two readings agree.");
    expect(db.prepare("SELECT json_extract(detail, '$.via') FROM history WHERE kind = 'handoff' ORDER BY id").pluck().all()).toEqual(["hire", "tell"]);
    await expect(call("tell", { threadId: keeper.id, message: "Not a worker" })).rejects.toThrow(/worker/);
    const dir = grantDirectory(join(bb.server.experimental_dataDir, "plugins", TAVERN.pluginId), worker.id);
    const grant = { threadId: worker.id, digest: "a".repeat(64), expiresAt: Date.now() + 60_000 };
    issueGrant(dir, grant);
    expect(guardFenced(dir)).toBe(false);
    const stop = vi.fn(async () => ({ ok: true }) as never);
    harness.sdk.stub("threads.stop", stop);
    harness.sdk.stub("threads.experimental_listCascade", async () => ({ threads: [{ threadId: worker.id, cascadeThreadIds: [] }] }));
    harness.sdk.stub("threads.experimental_listDescendants", async () => ({ threads: [{ threadId: worker.id, descendantIds: [] }] }));
    const archive = vi.fn(async () => ({ ok: true as const, archivedThreadIds: [worker.id] }));
    harness.sdk.stub("threads.archive", archive);
    await expect(call("release", { threadId: worker.id, keep: "next fix" }, "thr_outside")).rejects.toThrow(/current Keeper/);
    expect(JSON.parse(await call("release", { threadId: worker.id, keep: " next fix " }) as string)).toMatchObject({ reason: "next fix" });
    await call("release", { threadId: worker.id });
    expect(claimGrant(dir, worker.id, grant.digest)).toBeUndefined();
    expect(await harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread: worker, originPluginId: TAVERN.pluginId,
    }))).toMatchObject({ action: "reject", message: expect.stringContaining("released") });
    const role = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread: worker }));
    expect(role.tools.map(({ name }) => name)).toEqual(["journal"]);
    expect(stop).toHaveBeenCalledWith({ threadId: worker.id });
    await call("release", { threadId: worker.id });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(archive).toHaveBeenCalledExactlyOnceWith({ threadId: worker.id });
    expect(db.prepare("SELECT COUNT(*) FROM history WHERE kind = 'worker-released'").pluck().get()).toBe(1);
    expect(resolveThreadIdentity(db, worker.id)).toMatchObject({ job: "smith", state: "fenced" });
    expect(db.prepare("SELECT state FROM outbox WHERE target_thread_id = ?").pluck().all(worker.id)).toEqual(["cancelled"]);
    await expect(call("tell", { threadId: worker.id, message: "Too late" })).rejects.toThrow(/worker/);
  } finally {
    await harness.lifecycle.dispose();
    rmSync(dataDir, { force: true, recursive: true });
  }
});
