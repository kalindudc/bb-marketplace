import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { matchToolCall } from "../../src/core/matcher.ts";
import { grantDirectory, recordGuardCall } from "../../src/guard/grants-file.ts";
import { createStandingAccess } from "../../src/server/live-standing.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { createJournalStore } from "../../src/store/journal.ts";
import { createQuest } from "../../src/store/quests.ts";
import { createWork } from "../../src/server/work.ts";
import { createForgeService } from "../../src/server/forges/state.ts";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";

const fakeExec = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFile: fakeExec.run };
});

it.each([
  ["explicit registration", 0, false],
  ["registration with no plan or metadata", 0, false],
  ["RPC without a receipt", 0, false],
  ["RPC with another thread's receipt", 0, false],
  ["RPC with only a pre-call receipt", 0, false],
  ["RPC with another change's receipt", 0, false],
  ["RPC with a same-second receipt", 1, true],
  ["RPC with a receipt within the configured skew", 1, true],
  ["RPC with a receipt beyond the configured skew", 0, false],
  ["RPC with a qualifying draft receipt", 1, true],
  ["RPC with an env-prefixed draft receipt", 1, true],
  ["RPC with a matching planned forge", 1, true],
  ["RPC with another planned forge", 0, true],
  ["Tavern open", 1, true],
])("limits the exception for %s", async (scenario, own, allowed) => {
  const actor = "thr_fixture", url = "https://github.com/example/app/pull/1";
  const repository = "https://github.com/example/app", head = "a".repeat(40);
  const createdAt = "2026-11-10T10:00:00Z";
  const cwd = mkdtempSync(join(tmpdir(), "tavern-own-work-"));
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, dataDir: cwd });
  const db = registerTavern(bb, TAVERN);
  const { questId } = createQuest(db, { kind: "quest", title: "Fixture", mandate: "Test",
    keeper: { threadId: actor, name: "Wren" } }, 0);
  harness.sdk.stub("threads.get", async () => makeThreadResponse({ id: actor, environmentId: "env_fixture", projectId: "proj_fixture" }));
  harness.sdk.stub("environments.get", async () => ({ isGitRepo: true, path: cwd, hostId: "host_fixture", projectId: "proj_fixture" }));
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_fixture" }));
  fakeExec.run.mockImplementation((program, argv, _options, callback) => {
    const [group, verb] = argv;
    let output: string;
    if (program === "git") output = ({ remote: repository, "symbolic-ref": "feature", "rev-parse": head } as Record<string, string>)[group]!;
    else if (group === "api") output = JSON.stringify({ login: "writer" });
    else if (verb === "list") output = JSON.stringify(scenario === "Tavern open" ? [] : [{ url, headRefName: "feature", isCrossRepository: false }]);
    else if (verb === "create") output = url;
    else output = JSON.stringify({ url, state: "OPEN", isDraft: true, isCrossRepository: false, author: { login: "writer" },
      headRefName: "feature", headRefOid: head, createdAt });
    queueMicrotask(() => callback(null, output, ""));
    return {};
  });
  try {
    const call = (input: object) => harness.behavior.callAgentTool("tavern_work", input, { threadId: actor });
    if (scenario === "Tavern open") {
      const plan = { action: "plan", items: [{ id: "W1", title: "Revert first", track: "A", reverts: "W0", forge: "github" }] };
      await expect(call(plan)).rejects.toThrow();
      db.prepare("INSERT INTO work_items (quest_id,id,kind,title,track,state,updated_at) VALUES (?, 'W0', 'pr', 'First', 'A', 'deploy-failed', 0)").run(questId);
      await call(plan);
    } else if (scenario !== "registration with no plan or metadata") {
      const forge = scenario === "RPC with a matching planned forge" ? "github"
        : scenario === "RPC with another planned forge" ? "gitlab" : undefined;
      await call({ action: "plan", items: [{ id: "W1", title: "First", track: "A", ...(forge && { forge }) },
        ...(forge === "github" ? [{ id: "W2", title: "Another forge", track: "B", forge: "gitlab" }] : [])] });
    }
    const token = await createStandingAccess(bb.storage.kv).token(actor);
    const argv = ["gh", "pr", "create", "--draft"];
    if (scenario === "explicit registration" || scenario === "registration with no plan or metadata") {
      const result = JSON.parse(await call({ action: "register", id: "W1", forge: "github", url }) as string);
      if (scenario === "registration with no plan or metadata") {
        expect(result).toMatchObject({ id: "W1", title: "Pull request #1", track: "Unassigned", url, own: 0 });
      }
    } else if (scenario === "Tavern open") {
      await expect(call({ action: "open", id: "W1", forge: "gitlab", value: "main" })).rejects.toThrow(/planned.*forge/i);
      expect(fakeExec.run).not.toHaveBeenCalled();
      expect(JSON.parse(await call({ action: "open", id: "W1", value: "main" }) as string))
        .toMatchObject({ own: 1, reverts: "W0", forge: "github" });
    } else {
      if (scenario !== "RPC without a receipt") {
        const threadId = scenario === "RPC with another thread's receipt" ? "thr_other" : actor;
        const command = (scenario === "RPC with an env-prefixed draft receipt" ? "GH_REPO=example/app " : "") + argv.join(" ");
        const match = matchToolCall("bash", { command }, { cwd });
        if (match.kind === "none") throw new Error("Expected a recorded draft");
        const offsets: Record<string, number> = {
          "RPC with a same-second receipt": 999,
          "RPC with a receipt within the configured skew": 2_999,
          "RPC with a receipt beyond the configured skew": 3_000,
        };
        if (scenario.endsWith("configured skew") || scenario.endsWith("same-second receipt")) {
          const skew = scenario.endsWith("same-second receipt") ? 0 : 2;
          expect((await harness.behavior.runCli(["settings", "set", `forgeClockSkewSeconds=${skew}`], { threadId: actor })).exitCode).toBe(0);
        }
        const receipt = { threadId, match, decision: "recorded" as const,
          at: Date.parse(createdAt) + (offsets[scenario] ?? -1),
          ...(scenario !== "RPC with only a pre-call receipt" && { draftUrl: scenario === "RPC with another change's receipt" ? url.replace(/1$/, "2") : url }) };
        recordGuardCall(grantDirectory(join(cwd, "plugins", TAVERN.pluginId), threadId), receipt);
      }
      expect(await harness.behavior.callRpc("work.guard", { threadId: actor, token, argv, draftUrl: url })).toEqual({ allowed });
    }
    expect(db.prepare("SELECT own FROM work_items WHERE quest_id = ? AND id = 'W1'").pluck().get(questId)).toBe(own);
    if (scenario === "RPC with another planned forge") {
      expect(db.prepare("SELECT forge, url FROM work_items WHERE id = 'W1'").get()).toEqual({ forge: "gitlab", url: null });
      expect(db.prepare("SELECT forge, own FROM work_items WHERE url = ?").get(url)).toEqual({ forge: "github", own: 1 });
    }
    const review = ["gh", "pr", "edit", url, "--add-reviewer", "reviewer"];
    const receiptId = "914ecb1e-834b-45c8-99ad-aa3e637a0812";
    expect(await harness.behavior.callRpc("work.guard", { threadId: actor, token, argv: review, receiptId })).toEqual({ allowed });
    expect(db.prepare("SELECT label FROM transcript_receipts WHERE thread_id = ?").pluck().all(actor))
      .toEqual(allowed ? ["Recorded, not held: the quest's own PR"] : []);
    expect(db.prepare("SELECT COUNT(*) FROM history WHERE kind = 'work-review-recorded'").pluck().get()).toBe(0);
  } finally {
    fakeExec.run.mockReset();
    await harness.lifecycle.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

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
    const work = createWork(bb, db, createJournalStore(db, () => {}), createForgeService(bb, db), () => settings, join(bb.server.experimental_dataDir, "plugins", TAVERN.pluginId));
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
