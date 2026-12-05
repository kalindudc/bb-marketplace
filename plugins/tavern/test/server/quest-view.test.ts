import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { insertAsk } from "../../src/store/asks.ts";
import { createQuest } from "../../src/store/quests.ts";
import { writePlan } from "../../src/store/plans.ts";
import { replaceKeeper } from "../../src/store/slots.ts";

it("reads the new holder's ordered journal, the shared plan and the oldest open ask", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId,
    sdk: { threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) } } });
  const db = registerTavern(bb, TAVERN);
  const quest = createQuest(db, { kind: "quest", title: "Fixture", shortName: "fixture", mandate: "Verify the report",
    keeper: { threadId: "thr_first", name: "Wren" } }, 0);
  const { questId } = quest;
  try {
    writePlan(db, questId, { changeCount: 1, doneWhen: [{ id: "criteria", text: "Checks pass" }], notes: [], rules: [],
      deliverables: [{ id: "report", text: "A report", state: "seen" }] });
    const view = () => harness.behavior.callRpc("quest.view", { questId });
    await harness.behavior.callRpc("journal.edit", { threadId: "thr_first", action: "add", text: "Old holder's step" });
    for (const createdAt of [20, 10]) insertAsk(db, { questId, createdAt, threadId: "thr_first", asker: "Wren",
      question: `Choose by ${createdAt}`, why: "Only you can choose.", meanwhile: "Both are ready.", defaultAt: null,
      recommendation: 1, options: [{ label: "A", detail: "First option." }], heldActId: null, version: 1 });
    expect(await view()).toMatchObject({ standing: { oldestAt: 10, keeper: { threadId: "thr_first" } },
      asks: [{ createdAt: 10 }, { createdAt: 20 }] });
    replaceKeeper(db, questId, 1, "thr_second", "Fixture replacement", 30);
    await harness.behavior.callRpc("journal.edit", { threadId: "thr_second", action: "add", text: "Current holder's step" });
    expect(await view()).toMatchObject({
      standing: { oldestAt: 10, keeper: { threadId: "thr_second", revision: 2 } },
      steps: [{ text: "Current holder's step", status: "todo" }],
      plan: { doneWhen: [{ text: "Checks pass" }], deliverables: [{ text: "A report", state: "seen" }] },
    });
    await expect(harness.behavior.callRpc("quest.view", { questId: "qst_absent" })).rejects.toThrow(/Quest not found/);
  } finally { await harness.lifecycle.dispose(); }
});
