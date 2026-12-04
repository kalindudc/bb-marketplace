import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import tavern from "../../server.ts";
import lab from "../live/lab/server.ts";

it("refuses to open storage under the wrong plugin id", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "tavern" });
  try {
    expect(() => lab(bb)).toThrow(/expected tavern-lab/);
    expect(bb.storage.database().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
      .toEqual([]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it.each([["tavern", tavern], ["tavern-lab", lab]] as const)("registers status under %s", async (pluginId, plugin) => {
  const { bb, harness } = createFakePluginHost({ pluginId });
  try {
    await plugin(bb);
    expect(await harness.behavior.callRpc("status", null)).toEqual({ pluginId, ready: true });
    if (pluginId === "tavern-lab") {
      expect(await harness.behavior.callRpc("lab.whoami", null)).toEqual({
        experimental_caller: { kind: "client" }, experimental_signal: { aborted: false, reason: null },
      });
      expect(await harness.behavior.callRpc("lab.whoami", null, {
        experimental_caller: { kind: "plugin", pluginId: "test-caller" },
      })).toEqual({
        experimental_caller: { kind: "plugin", pluginId: "test-caller" },
        experimental_signal: { aborted: false, reason: null },
      });
    } else {
      expect(harness.inspection.registrations.rpcMethods).not.toContain("lab.whoami");
    }
    expect(bb.storage.database().prepare("SELECT name FROM sqlite_master WHERE name = 'quests'").get())
      .toEqual({ name: "quests" });
  } finally {
    await harness.lifecycle.dispose();
  }
});
