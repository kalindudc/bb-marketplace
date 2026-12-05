import { randomUUID } from "node:crypto";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { matchToolCall } from "../../src/core/matcher.ts";
import { claimGrant, grantDirectory, recordGuardCall } from "../../src/guard/grants-file.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { recordedRollback } from "../../src/store/deploys.ts";
import { createQuest } from "../../src/store/quests.ts";

it("leaves approval on the exact production card and notifies once for the matching rollback", async () => {
  const actor = "thr_fixture", root = process.cwd();
  const notify = vi.fn(async () => ({ ok: true, channels: ["mobile"] }));
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, sdk: { plugins: { callRpc: notify } } });
  const db = registerTavern(bb, TAVERN);
  const { questId } = createQuest(db, { kind: "quest", title: "Fixture", mandate: "Test",
    keeper: { threadId: actor, name: "Wren" } }, 0);
  const command = "kubectl --context prod-fixture -n sample rollout undo deployment/web";
  const undo = "kubectl --context prod-fixture -n sample rollout undo deployment/web --to-revision=2";
  const url = "https://deploy.example/runs/8";
  const dir = grantDirectory(`${bb.server.experimental_dataDir}/plugins/${TAVERN.pluginId}`, actor);
  const call = (input: object) => harness.behavior.callAgentTool("tavern_work", input, { threadId: actor });
  const input = { action: "rollback", id: "W1", command, undo };
  try {
    await expect(call(input)).rejects.toThrow(/failed deploy/);
    db.prepare("INSERT INTO work_items (quest_id,id,kind,title,track,state,updated_at) VALUES (?, 'W1','pr','First','A','deploy-failed',0)").run(questId);
    const row = db.prepare(`INSERT INTO deployments (forge,repository,event_id,environment,state,sha,at,url)
      VALUES ('github','https://github.com/example/app','failed','preview','failure',?,1,?)`).run("a".repeat(40), url).lastInsertRowid;
    db.prepare("INSERT INTO work_deployments (quest_id,item,deployment) VALUES (?,'W1',?)").run(questId, row);
    await expect(call({ ...input, command: "echo unrelated" })).rejects.toThrow(/production approval/);
    const commandNote = command + "\u202e\u0001";
    expect(JSON.parse(String(await call({ ...input, command: commandNote, undo: undo + "\u2066\u0000" }))))
      .toMatchObject({ notice: expect.stringMatching(/if the guard holds it/i) });
    expect(db.prepare("SELECT command, undo FROM rollback_notes").get()).toEqual({ command, undo });
    expect(notify).not.toHaveBeenCalled();
    const attempt = async (command: string) => {
      const match = matchToolCall("bash", { command }, { cwd: root });
      if (match.kind !== "production") throw new Error("Expected a production hold");
      const { digest } = match.act;
      recordGuardCall(dir, { decision: "held", match, threadId: actor, at: Date.now() - 2, recordId: randomUUID() });
      await harness.behavior.callAgentTool("tavern_grant", { digest }, { threadId: actor });
      return digest;
    };
    const different = await attempt(command + " --to-revision=1");
    expect(await harness.behavior.callRpc("heldCard", { threadId: actor })).not.toHaveProperty("rollback");
    expect(claimGrant(dir, actor, different)).toBeUndefined();
    const digest = await attempt(command);
    const asks = await harness.behavior.callRpc("ask.list", {}) as { exact: { command: string; rollback?: unknown }; id: string; version: number }[];
    expect(asks.find(x => x.exact.command === command)?.exact.rollback).toEqual({ item: "W1", environment: "preview", undo, url });
    expect(claimGrant(dir, actor, digest)).toBeUndefined();
    await harness.behavior.callAgentTool("tavern_grant", { digest }, { threadId: actor });
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    const note = notify.mock.calls as unknown as [{ input: { body: string } }][];
    expect(note.filter(([{ input }]) => input.body.includes("rollback"))).toHaveLength(1);
    expect(claimGrant(dir, actor, digest)).toBeUndefined();

    const deploy = (id: string, environment: string, state: string, at: number) => {
      const next = db.prepare(`INSERT INTO deployments (forge,repository,event_id,environment,state,sha,at)
        VALUES ('github','https://github.com/example/app',?,?,?,?,?)`).run(id, environment, state, "a".repeat(40), at).lastInsertRowid;
      db.prepare("INSERT INTO work_deployments VALUES (?,'W1',?)").run(questId, next);
    };
    deploy("other-success", "staging", "success", 2);
    expect(recordedRollback(db, questId, command)).toMatchObject({ item: "W1", environment: "preview" });
    deploy("retry", "preview", "pending", 3);
    expect(recordedRollback(db, questId, command)).toBeUndefined();
    deploy("new-failure", "preview", "failure", 4);
    expect(recordedRollback(db, questId, command)).toBeUndefined();
    await call(input);
    expect(recordedRollback(db, questId, command)).toMatchObject({ item: "W1", environment: "preview" });
    deploy("recovered", "preview", "success", 5);
    expect(recordedRollback(db, questId, command)).toBeUndefined();
    deploy("failed-again", "preview", "failure", 6);
    await call(input);
    db.prepare("UPDATE work_items SET state = 'reverted'").run();
    expect(recordedRollback(db, questId, command)).toBeUndefined();
    await expect(call(input)).rejects.toThrow(/failed deploy/);
  } finally {
    await harness.lifecycle.dispose();
  }
});
