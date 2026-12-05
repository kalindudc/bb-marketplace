import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { createMemberTitles } from "../../src/server/member-titles.ts";
import { appendHistory } from "../../src/store/history.ts";

it("updates open matching legacy titles once, follows a quest rename, and leaves manual and archived titles alone", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    const threads = new Map<string, ReturnType<typeof makeThreadResponse>>();
    function add(id: string, name: string, title: string, archivedAt: number | null = null) {
      threads.set(id, makeThreadResponse({ id, title, originPluginId: TAVERN.pluginId, archivedAt }));
      return createQuest(db, { kind: "quest", name, title: "Long fixture goal", mandate: "Fixture goal",
        keeper: { name: "Cove", threadId: id } }, 1).questId;
    }
    const keeper = add("thr_keeper", "New check", "Old check");
    appendHistory(db, { questId: keeper, at: 2, kind: "quest-renamed", detail: { name: "New check", from: "Old check" } });
    const manual = add("thr_manual", "Manual check", "My own title");
    add("thr_archived", "Archive check", "Archive check", 3);
    threads.set("thr_worker", makeThreadResponse({ id: "thr_worker", title: "Finch", originPluginId: TAVERN.pluginId }));
    insertWorker(db, { threadId: "thr_worker", questId: keeper, name: "Finch", job: "ranger", family: "test",
      brief: "Ranger: Read the logs\nDo not edit." });

    harness.sdk.stub("threads.get", async ({ threadId }) => threads.get(threadId)!);
    harness.sdk.stub("threads.update", async ({ threadId, title }) => {
      threads.set(threadId, { ...threads.get(threadId)!, title: title ?? null });
      return threads.get(threadId)!;
    });
    const titles = createMemberTitles(bb, db, TAVERN.pluginId);
    const upgrade = () => titles.backfill(new AbortController().signal);
    await upgrade();
    await upgrade();
    expect(harness.inspection.sdk.callsTo("threads.update")).toHaveLength(2);
    expect(threads.get("thr_keeper")?.title).toBe("Cove · New check");
    expect(threads.get("thr_worker")?.title).toBe("Finch · Read the logs");

    await harness.behavior.callRpc("quest.rename", { questId: keeper, name: "Final check" });
    expect(threads.get("thr_keeper")?.title).toBe("Cove · Final check");
    threads.set("thr_keeper", { ...threads.get("thr_keeper")!, title: "Pinned by me" });
    await harness.behavior.callRpc("quest.rename", { questId: keeper, name: "Last check" });
    await harness.behavior.callRpc("quest.rename", { questId: manual, name: "Other check" });
    expect(threads.get("thr_keeper")?.title).toBe("Pinned by me");
    expect(threads.get("thr_manual")?.title).toBe("My own title");
    expect(threads.get("thr_archived")?.title).toBe("Archive check");
    expect(harness.inspection.sdk.callsTo("threads.update")).toHaveLength(3);
  } finally {
    await harness.lifecycle.dispose();
  }
});
