import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { insertAsk } from "../../src/store/asks.ts";
import { createQuest } from "../../src/store/quests.ts";
import { expectPlainWords } from "../fixtures/plain-words.ts";

it("lists named quests, the home Keeper, setup and settings without machine notation by default", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, appUrl: "https://bb.example",
    sdk: { threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId, projectId: "proj_fixture" }) } } });
  const db = registerTavern(bb, TAVERN);
  const run = async (...args: string[]) => {
    const result = await harness.behavior.runCli(args);
    expect(result.exitCode, result.stderr).toBe(0);
    return result.stdout!;
  };
  try {
    const title = "Watch Rowan's open changes and keep a lengthy report with all of the detailed instructions";
    const start = (kind: "outpost" | "home", name: string | undefined, threadId: string) =>
      createQuest(db, { kind, title, name, mandate: title, keeper: { name: "Alder", threadId } }, 1);
    const watch = start("outpost", undefined, "thr_watch");
    start("home", "Tavern home", "thr_home");
    await run("settings", "set", "houseRules=Send the whole sample");
    const other = start("outpost", watch.name, "thr_other");
    createQuest(db, { kind: "outpost", title: `[fixture: repeat] ${title}`, mandate: title, keeper: { name: "Reed", threadId: "thr_tagged" } }, 1);
    await harness.behavior.callRpc("quest.drop", { questId: createQuest(db, { kind: "quest", title: "Dry run", mandate: "Try a draft.",
      keeper: { name: "Bramble", threadId: "thr_dropped" } }, 1).questId, reason: "The draft was already ready." });
    const finished = createQuest(db, { kind: "quest", title: "Field report", mandate: "Publish the report.",
      keeper: { name: "Beech", threadId: "thr_finished" } }, 1);
    await harness.behavior.callRpc("quest.close", { questId: finished.questId, summary: "The report is ready.", notDone: "None", doneWhen: [] });
    const long = createQuest(db, { kind: "quest", title: "Old watch", mandate: "Check the station.",
      keeper: { name: "Oak", threadId: "thr_long" } }, 1);
    const reason = "The station was already checked and the new keeper did not need any of the older calibration instructions for this watch.";
    await harness.behavior.callRpc("quest.drop", { questId: long.questId, reason: `${reason}\nDo not publish the old notes.` });
    expect((await run("status", "--quest", finished.questId)).split("\n")[0]).toMatchInlineSnapshot(`
      "Completed · Field report · Keeper Beech · spend unknown; cap not enforced"
    `);
    expect((await run("quests", "--quest", long.questId)).split("\n")[0]).toMatchInlineSnapshot(`
      "Dropped · Old watch · Keeper Oak · The station was already checked and the new keeper did not need any of the older calibration… · spend unknown; cap not enforced"
    `);
    expect(await run("status", "--quest", long.questId, "--detail")).toContain(`${reason}\nDo not publish the old notes.`);
    const status = await run("status");
    expect(status).toMatch(/Dropped · Dry run · Keeper Bramble · The draft was already ready/);
    expect(status.match(/Watch Rowan's open changes · Quest \d+/g)).toHaveLength(3);
    expect((await run("status", "--quest", watch.questId)).match(/Quest \d+/)?.[0])
      .not.toBe((await run("status", "--quest", other.questId)).match(/Quest \d+/)?.[0]);
    expect(status).toContain("Watch Rowan's open changes");
    expect(status).not.toContain("lengthy report");
    expect(await run("status", "--detail")).toContain(watch.questId);
    expect(JSON.parse(await run("status", "--json"))).toEqual(expect.arrayContaining([
      expect.objectContaining({ quest: expect.objectContaining({ questId: watch.questId, title }) }),
    ]));
    expect(JSON.parse(await run("home", "--json"))).toMatchObject({ name: "Alder", threadId: "thr_home" });
    const home = await run("home"), setup = await run("setup", "status"), settings = await run("settings", "list");
    expect(home).toContain("Alder");
    expect(setup).toContain("Tavern setup");
    expect(JSON.parse(await run("setup", "status", "--json"))).toMatchObject({ state: "not-started", threadId: null });
    expect(settings).not.toContain("Send the whole sample");
    expect(await run("settings", "list", "--detail")).toContain("Send the whole sample");
    expect(JSON.parse(await run("settings", "list", "--json"))).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "houseRules", value: "Send the whole sample" }),
    ]));
    expect(await run("asks")).toBe("No open asks.");
    const ask = insertAsk(db, { questId: watch.questId, threadId: "thr_watch", asker: "Alder", question: "Check again?",
      why: "A choice matters.", meanwhile: "Waiting", defaultAt: null, version: 3, createdAt: 2, heldActId: null,
      options: [{ label: "Check", detail: "Read the reports again." }], recommendation: 1 });
    const asks = await run("asks");
    expect(asks).toContain("Alder · Check again?");
    expect(await run("asks", "--detail")).toContain(ask.id);
    expectPlainWords([status, home, setup, settings, asks]);
  } finally { await harness.lifecycle.dispose(); }
});
