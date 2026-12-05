import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";

it("offers only proof the close service can use, in the current quest", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    const addQuest = (threadId: string) => createQuest(db, { kind: "quest", title: "Field report", mandate: "Review the readings",
      keeper: { name: "Wren", threadId } }, 0).questId;
    const questId = addQuest("thr_keeper");
    const other = addQuest("thr_other");
    const work = db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, state, url, updated_at)
      VALUES (?, ?, ?, ?, 'Report', ?, 'https://example.com/pull/1', 1)`);
    work.run(questId, "summary", "pr", "Combine the readings", "merged");
    work.run(questId, "preview", "deploy", "Publish the preview", "deployed");
    work.run(questId, "retry", "pr", "Publish the report", "deploy-failed");
    work.run(questId, "draft", "pr", "Compare last week's readings", "approved");
    work.run(questId, "reverted", "pr", "Reverted report", "reverted");
    work.run(other, "other", "pr", "Other work", "merged");
    db.prepare(`INSERT INTO workers (thread_id, quest_id, job, name, model_family, state)
      VALUES ('thr_checker', ?, 'warden', 'Juniper', 'other', 'released')`).run(questId);
    const verdict = db.prepare(`INSERT INTO verdicts (id, quest_id, checker_thread_id, maker_thread_id, commit_sha,
      checker_model_family, maker_model_family, result, evidence, maker_confirmed)
      VALUES (?, ?, 'thr_checker', 'thr_maker', 'abc', 'other', 'test', ?, '[]', ?)`);
    verdict.run("checked", questId, "verified", 1);
    verdict.run("rejected", questId, "rejected", 1);
    verdict.run("unconfirmed", questId, "verified", 0);
    verdict.run("other-verdict", other, "verified", 1);
    const proofs = () => harness.behavior.callRpc("quest.completionProofs", { questId });
    await expect(harness.behavior.callRpc("quest.completionProofs", { questId }, {
      experimental_caller: { kind: "plugin", pluginId: "fixture" },
    })).rejects.toMatchObject({ code: "forbidden" });
    expect(await proofs()).toEqual([
      { id: "checked", kind: "verdict", threadId: "thr_checker", checker: "Juniper", number: 1 },
      { id: "summary", kind: "work", title: "Combine the readings", state: "merged", threadId: "thr_keeper", url: "https://example.com/pull/1" },
      { id: "preview", kind: "work", title: "Publish the preview", state: "deployed", threadId: "thr_keeper", url: "https://example.com/pull/1" },
      { id: "retry", kind: "work", title: "Publish the report", state: "deploy-failed", threadId: "thr_keeper", url: "https://example.com/pull/1" },
    ]);
    db.prepare("UPDATE work_items SET state = 'reverted' WHERE quest_id = ? AND id = 'summary'").run(questId);
    expect(await proofs()).toHaveLength(3);
  } finally { await harness.lifecycle.dispose(); }
});
