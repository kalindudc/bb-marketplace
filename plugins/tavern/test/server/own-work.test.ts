import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { defaultSettings } from "../../src/core/settings.ts";
import { createJournalStore } from "../../src/store/journal.ts";
import { createQuest } from "../../src/store/quests.ts";
import { createWork } from "../../src/server/work.ts";
import { createForgeService } from "../../src/server/forges/state.ts";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";

it("records exact review actions only for the quest's own PR and never trusts a spoofed target", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    const origin = createQuest(db, { kind: "quest", title: "First", mandate: "Test", keeper: { threadId: "thr_first", name: "Wren" } }, 0);
    const unrelated = createQuest(db, { kind: "quest", title: "Second", mandate: "Test", keeper: { threadId: "thr_second", name: "Oak" } }, 0);
    const own = "https://github.com/example/app/pull/1", other = "https://github.com/example/app/pull/2";
    const put = db.prepare("INSERT INTO work_items (quest_id, id, kind, title, track, forge, url, own, updated_at) VALUES (?, ?, 'pr', ?, 'A', 'github', ?, ?, 0)");
    put.run(origin.questId, "W1", "Mine", own, 1);
    put.run(unrelated.questId, "W2", "Tracked", other, 0);
    const settings = defaultSettings();
    const work = createWork(bb, db, createJournalStore(db, () => {}), createForgeService(bb, db), () => settings);
    const rereview = (url: string) => ["gh", "pr", "edit", url, "--add-reviewer", "reviewer"];
    expect(await work.reviewAllowed("thr_first", rereview(own))).toBe(true);
    expect(await work.reviewAllowed("thr_second", rereview(own))).toBe(false);
    expect(await work.reviewAllowed("thr_second", rereview(other))).toBe(false);
    expect(await work.reviewAllowed("thr_first", [...rereview(other), own])).toBe(false);
    expect(await work.reviewAllowed("thr_first", ["gh", "pr", "merge", own])).toBe(false);
    settings.alwaysAsk = "send";
    expect(await work.reviewAllowed("thr_first", rereview(own))).toBe(false);
  } finally { await harness.lifecycle.dispose(); }
});
