import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import type { PauseControl } from "../../src/server/guard/pause.ts";
import { pauseRpc, registerPauseRpc } from "../../src/server/rpc.ts";
import { SURFACES_TAG } from "../../src/core/surfaces-rpc.ts";

const state = { global: null, quest: null, stopping: [], heldThreads: 0, label: "Not paused", detail: "No holds." };

it("rejects plugin-origin resumes on the same RPC used by the page and palette", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "tavern" });
  const pause = { pause: vi.fn(() => state), resume: vi.fn(() => state), status: vi.fn(() => state) };
  registerPauseRpc(bb, pause as unknown as PauseControl);
  const caller = { experimental_caller: { kind: "plugin", pluginId: "fixture" } } as const;
  try {
    for (const input of [{}, { questId: "qst_fixture" }]) {
      expect(await harness.behavior.callRpc("pause.pause", input, caller)).toEqual(state);
      await expect(harness.behavior.callRpc("pause.resume", input, caller)).rejects.toThrow("Only you can resume work in Tavern.");
    }
    expect(pause.resume).not.toHaveBeenCalled();
    expect(await harness.behavior.callRpc("pause.resume", {})).toEqual(state);
    expect(pause.resume).toHaveBeenCalledOnce();
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("subscribes the pause status to surface changes, including BB stop confirmation", () => {
  expect(pauseRpc["pause.status"].tags?.({}, state)).toEqual([SURFACES_TAG]);
});
