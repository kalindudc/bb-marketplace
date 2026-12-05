import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";

it("refuses oversized plan, report, close fields and serialized ledger pages in UTF-8 bytes", async () => {
  const threadId = "thr_keeper";
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  const { questId } = createQuest(db, { kind: "quest", shortName: "limits", title: "Limits", mandate: "Check",
    keeper: { threadId, name: "Wren" } }, 0);
  try {
    await harness.behavior.runCli(["settings", "set", "planItemBytes=10", "reportSummaryBytes=12",
      "reportEvidenceBytes=14", "closeSummaryBytes=16", "ledgerPageBytes=200"]);
    const call = (tool: string, input: object) => harness.behavior.callAgentTool(`tavern_${tool}`, input, { threadId });
    const plan = { basedOn: 0, section: "doneWhen", id: "step" };
    const close = { questId, summary: "Done", notDone: "None", doneWhen: [{ id: "step", evidence: "Pass" }] };
    const rpcClose = (input: object) => harness.behavior.callRpc("quest.close", input);
    await expect(call("plan", { ...plan, text: "é".repeat(6) })).rejects.toThrow(/Plan item text.*10 bytes/);
    await expect(call("report", { status: "done", summary: "é".repeat(7) })).rejects.toThrow(/Report summary.*12 bytes/);
    await expect(call("report", { status: "done", summary: "OK", evidence: "é".repeat(8) })).rejects.toThrow(/Report evidence.*14 bytes/);
    expect(db.prepare("SELECT COUNT(*) FROM history").pluck().get()).toBe(0);
    await expect(call("plan", { ...plan, text: "é".repeat(5) })).resolves.toContain('"changeCount":1');
    await expect(rpcClose({ ...close, summary: "é".repeat(9) })).rejects.toThrow(/Close summary.*16 bytes/);
    await expect(rpcClose({ ...close, notDone: "é".repeat(9) })).rejects.toThrow(/Not-done summary.*16 bytes/);
    await expect(rpcClose({ ...close, doneWhen: [{ id: "step", evidence: "é".repeat(8) }] })).rejects.toThrow(/Done-when evidence.*14 bytes/);
    await expect(call("ledger", { section: "plan" })).rejects.toThrow(/Ledger page.*200 bytes/);
    await harness.behavior.runCli(["settings", "set", "ledgerPageBytes=1000"]);
    await expect(call("ledger", { section: "plan" })).resolves.toContain("é".repeat(5));
    await expect(rpcClose(close)).resolves.toEqual({ questId, state: "closed" });
  } finally { await harness.lifecycle.dispose(); }
});
