import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { WORKER_JOBS } from "../../src/core/jobs.ts";
import { createQuest } from "../../src/store/quests.ts";
import { replaceKeeper } from "../../src/store/slots.ts";

it("shares one parallel status pass across surfaces and resolves each class, former Keeper and descendant", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const get = vi.fn(async ({ threadId }: { threadId: string }) => { await gate; return makeThreadResponse({ id: threadId }); });
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, sdk: { threads: { get } } });
  const db = registerTavern(bb, TAVERN);
  try {
    const make = (id: string, kind: "quest" | "home" = "quest") => createQuest(db, {
      kind, title: id, shortName: id, mandate: "Check the fixture", keeper: { threadId: id, name: "Wren" },
    }, 1);
    const quest = make("thr_former");
    const home = make("thr_home", "home");
    const closed = make("thr_closed");
    db.prepare("UPDATE quests SET state = 'closed' WHERE quest_id = ?").run(closed.questId);
    const { slot } = replaceKeeper(db, quest.questId, 1, "thr_holder", "Fixture handoff", 2);
    for (const job of WORKER_JOBS) db.prepare(`INSERT INTO workers
      (thread_id, quest_id, job, name, model_family, state) VALUES (?, ?, ?, ?, '', 'bound')`)
      .run(job, quest.questId, job, job);
    db.prepare("INSERT INTO guard_descendants (thread_id, quest_id, root_thread_id) VALUES ('child', ?, 'ranger')").run(quest.questId);
    const ids = ["thr_former", "thr_holder", "thr_home", "thr_closed", "child", ...WORKER_JOBS, ...Array.from({ length: 491 }, (_, i) => `unmanaged-${i}`)];
    const rows = harness.behavior.callRpc("rows.identity", { threadIds: ids });
    const needs = harness.behavior.callRpc("needs.list", {});
    const view = harness.behavior.callRpc("quest.view", { questId: quest.questId });
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    release();
    const [result, queue, space] = await Promise.all([rows, needs, view]);
    expect(get).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject([
      { threadId: "thr_former", job: "keeper", former: true, formerName: "Wren" },
      { threadId: "thr_holder", job: "keeper", former: false },
      { threadId: "thr_home", job: "home-keeper", questId: home.questId },
      { threadId: "thr_closed", standing: { state: "Done" } },
      { threadId: "child", job: "ranger", descendant: true },
      ...WORKER_JOBS.map(job => ({ threadId: job, job })),
    ]);
    expect(queue).toMatchObject({ count: 0 });
    expect(space).toMatchObject({ standing: { keeper: { threadId: "thr_holder", name: slot.name } } });
    for (const [method, input] of [["rows.identity", { threadIds: ids }], ["needs.list", {}], ["quest.view", { questId: quest.questId }]] as const)
      await expect(harness.behavior.callRpc(method, input, { experimental_caller: { kind: "plugin", pluginId: "fixture" } })).rejects.toThrow(/Tavern client/);
  } finally { release(); await harness.lifecycle.dispose(); }
});
