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
import { resolveThreadIdentity } from "../../src/server/identity.ts";
import { createQuest } from "../../src/store/quests.ts";
import { setGlobalPause, setQuestHold } from "../../src/store/pause.ts";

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
        model: "openai/gpt-6.1-sol", reasoningLevel: "xhigh", prompt: "Make it" });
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
    expect(await call("hire", { job: "smith", brief: "Make it" })).toContain(worker.id);
    await expect(call("hire", { job: "smith", brief: "Another" })).rejects.toThrow(/cap/);
    expect(await call("ledger", {}, worker.id)).toContain("Make it");
    await call("tell", { threadId: worker.id, message: "Follow up" });
    await expect(call("tell", { threadId: keeper.id, message: "Not a worker" })).rejects.toThrow(/worker/);
    const dir = grantDirectory(join(bb.server.experimental_dataDir, "plugins", TAVERN.pluginId), worker.id);
    const grant = { threadId: worker.id, digest: "a".repeat(64), expiresAt: Date.now() + 60_000 };
    issueGrant(dir, grant);
    expect(guardFenced(dir)).toBe(false);
    const stop = vi.fn(async () => ({ ok: true }) as never);
    harness.sdk.stub("threads.stop", stop);
    await call("release", { threadId: worker.id });
    expect(claimGrant(dir, worker.id, grant.digest)).toBeUndefined();
    expect(await harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread: worker, originPluginId: TAVERN.pluginId,
    }))).toMatchObject({ action: "reject", message: expect.stringContaining("released") });
    const role = await harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread: worker }));
    expect(role.tools.map(({ name }) => name)).toEqual(["journal"]);
    expect(stop).toHaveBeenCalledWith({ threadId: worker.id });
    await call("release", { threadId: worker.id });
    expect(stop).toHaveBeenCalledTimes(2);
    expect(db.prepare("SELECT COUNT(*) FROM history WHERE kind = 'worker-released'").pluck().get()).toBe(1);
    expect(resolveThreadIdentity(db, worker.id)).toMatchObject({ job: "smith", state: "fenced" });
    expect(db.prepare("SELECT state FROM outbox WHERE target_thread_id = ?").pluck().all(worker.id)).toEqual(["cancelled"]);
    await expect(call("tell", { threadId: worker.id, message: "Too late" })).rejects.toThrow(/worker/);
  } finally {
    await harness.lifecycle.dispose();
    rmSync(dataDir, { force: true, recursive: true });
  }
});
