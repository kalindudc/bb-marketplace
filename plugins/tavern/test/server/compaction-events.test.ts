import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { observeCompactions } from "../../src/server/events.ts";
import { openDatabase } from "../../src/store/db.ts";
import { readHistory } from "../../src/store/history.ts";
import { createQuest } from "../../src/store/quests.ts";

it("records a member's compaction once without enqueuing a wake", async () => {
  const list = vi.fn().mockResolvedValue([{ seq: 25, createdAt: 1_000, type: "thread/compacted" }]);
  const { bb, harness } = createFakePluginHost({ sdk: { threads: { events: { list } } } });
  try {
    const db = openDatabase(bb.storage);
    const thread = makeThreadResponse({ id: "thr_keeper" });
    const { questId } = createQuest(db, { kind: "quest", shortName: "sample", title: "Sample", mandate: "Check",
      keeper: { name: "Keeper", threadId: thread.id } }, 0);
    observeCompactions(bb, db);
    const emit = (sequence: number) => harness.behavior.emitThreadEvent("experimental_thread.events", { thread, sequence });
    await Promise.all([emit(26), emit(26)]);
    await emit(27);
    await harness.behavior.emitThreadEvent("experimental_thread.events", {
      thread: makeThreadResponse({ id: "thr_unmanaged" }), sequence: 50,
    });
    expect(list).not.toHaveBeenCalledWith(expect.objectContaining({ threadId: "thr_unmanaged" }));
    expect(readHistory(db, questId, 10).filter(row => row.kind === "thread-compacted"))
      .toEqual([{ questId, kind: "thread-compacted", at: 1_000, detail: { threadId: thread.id, sequence: 25 } }]);
    expect(db.prepare("SELECT COUNT(*) FROM outbox").pluck().get()).toBe(0);
  } finally {
    await harness.lifecycle.dispose();
  }
});
