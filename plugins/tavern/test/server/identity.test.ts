import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { resolveThreadIdentity } from "../../src/server/identity.ts";
import { createQuest } from "../../src/store/quests.ts";

it("caches ancestry misses and refreshes them on parent changes or Keeper adoption without another walk", async () => {
  const top = makeThreadResponse({ id: "thr_top" });
  let mid = makeThreadResponse({ id: "thr_mid", parentThreadId: top.id });
  const leaf = makeThreadResponse({ id: "thr_leaf", parentThreadId: mid.id });
  const other = makeThreadResponse({ id: "thr_other" });
  const get = vi.fn(async ({ threadId }) => threadId === mid.id ? mid : threadId === top.id ? top : other);
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, sdk: {
    threads: { get }, system: { config: async () => ({ primaryHostId: null }) },
  } });
  const db = registerTavern(bb, TAVERN);
  const dispatch = () => harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({ thread: leaf }));
  try {
    for (let i = 0; i < 3; i++) await dispatch();
    expect(get.mock.calls.map(([{ threadId }]) => threadId)).toEqual([mid.id, top.id]);
    mid = { ...mid, parentThreadId: other.id };
    await harness.behavior.emitThreadEvent("experimental_thread.parentChanged", { thread: mid, previousParentThreadId: top.id });
    await dispatch();
    expect(get).toHaveBeenCalledWith({ threadId: other.id });
    expect(resolveThreadIdentity(db, leaf.id)).toBeUndefined();
    get.mockClear();
    const { questId } = createQuest(db, { kind: "quest", title: "New", shortName: "new",
      mandate: "Check", keeper: { name: "Keeper", threadId: other.id } }, 0);
    await dispatch();
    expect(resolveThreadIdentity(db, leaf.id)).toMatchObject({ questId, rootThreadId: other.id });
    expect(get).not.toHaveBeenCalled();
  } finally { await harness.lifecycle.dispose(); }
});
