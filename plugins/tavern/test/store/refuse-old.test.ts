import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import tavern from "../../server.ts";

it("refuses the 0.4.0 database before attempting migrations or registering status", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "tavern" });
  try {
    const db = bb.storage.database();
    db.exec("CREATE TABLE questlog_history (id INTEGER PRIMARY KEY)");
    const migrate = vi.spyOn(bb.storage, "migrate");
    expect(() => tavern(bb)).toThrow(/Tavern 0\.4\.0.*Back up.*data\.db/);
    expect(migrate).not.toHaveBeenCalled();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
      .toEqual([{ name: "questlog_history" }]);
  } finally {
    await harness.lifecycle.dispose();
  }
});
