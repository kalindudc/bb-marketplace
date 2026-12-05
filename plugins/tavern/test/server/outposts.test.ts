import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { scheduleRound } from "../../src/server/wakes.ts";
import { resolveThreadIdentity } from "../../src/server/identity.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker } from "../../src/store/workers.ts";

it("shows an inactive outpost as Idle and only retires from a client", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    harness.sdk.stub("threads.get", async ({ threadId }) => makeThreadResponse({ id: threadId, status: "idle" }));
    harness.sdk.stub("threads.stop", async () => ({ ok: true }));
    const { questId } = createQuest(db, { kind: "outpost", title: "Watch", mandate: "Keep watch",
      keeper: { threadId: "thr_outpost", name: "Ash" } }, 0);
    expect(await harness.behavior.callRpc("quest.status", { questId })).toMatchObject([{ state: "Idle" }]);
    await expect(harness.behavior.callRpc("quest.drop", { questId, reason: "Done" })).rejects.toThrow(/Cannot close/);
    const result = await harness.behavior.callAgentTool("tavern_plan", { section: "charter", basedOn: 0, id: "ownership",
      text: JSON.stringify({ paths: ["docs/**"] }) }, { threadId: "thr_outpost" });
    expect(result).toContain("tavern-ask");
    const [card] = await harness.behavior.callRpc("ask.list", { questId }) as { id: string; version: number }[];
    expect(card).toMatchObject({ outpost: {
      previous: { instructions: "Keep watch", paths: [] }, next: { instructions: "Keep watch", paths: ["docs/**"] },
    } });
    expect(db.prepare("SELECT outpost_charter FROM quests WHERE quest_id = ?").pluck().get(questId)).toBeNull();
    expect((await harness.behavior.runCli(["retire", questId], { threadId: "thr_agent" })).exitCode).not.toBe(0);
    await expect(harness.behavior.callRpc("quest.retire", { questId }, { experimental_caller: { kind: "plugin", pluginId: "sample" } })).rejects.toThrow(/client/);
    insertWorker(db, { questId, threadId: "thr_worker", job: "wanderer", name: "Birch", family: "fixture", brief: "Watch" });
    scheduleRound(db, questId, "thr_worker", "thr_outpost", 10, defaultSettings(), Date.now());
    expect((await harness.behavior.runCli(["retire", questId])).exitCode).toBe(0);
    expect(db.prepare("SELECT state, retired_at FROM quests WHERE quest_id = ?").get(questId)).toMatchObject({ state: "open", retired_at: expect.any(Number) });
    expect(db.prepare("SELECT state FROM workers WHERE thread_id = 'thr_worker'").pluck().get()).toBe("released");
    expect(db.prepare("SELECT state FROM wakes").pluck().get()).toBe("cancelled");
    expect(resolveThreadIdentity(db, "thr_outpost")?.state).toBe("fenced");
    // People read a retired outpost as Retired, counted apart from completed and dropped; the agent contract keeps Done.
    const { standings } = await harness.behavior.callRpc("needs.list", {}, { experimental_caller: { kind: "client" } }) as { standings: { quest: { questId: string }; state: string }[] };
    expect(standings.find(row => row.quest.questId === questId)?.state).toBe("Retired");
    expect(await harness.behavior.callRpc("quest.status", { questId })).toMatchObject([{ state: "Done" }]);
    expect((await harness.behavior.runCli(["status"])).stdout).toMatch(/^Retired · Outpost: Watch/m);
  } finally {
    await harness.lifecycle.dispose();
  }
});
