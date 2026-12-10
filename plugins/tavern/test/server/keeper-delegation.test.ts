import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import tavernGuard, { type ToolCallHook, type ToolResultHook } from "../../adapters/pi/extension.ts";
import { registerTavern } from "../../server.ts";
import type { QuestKind } from "../../src/core/quest.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertWorker, releaseWorker } from "../../src/store/workers.ts";
import { expectPlainWords } from "../fixtures/plain-words.ts";

const threadId = "thr_keeper";
const commit = "git -C . -c commit.gpgsign=false commit --allow-empty -qm Fixture";

async function fixture(kind: QuestKind = "quest") {
  const root = mkdtempSync(join(tmpdir(), "tavern-delegation-"));
  execFileSync("git", ["init", "-q", root]);
  for (const [key, value] of [["user.name", "Fixture"], ["user.email", "fixture@example.com"], ["core.hooksPath", "/dev/null"]]) {
    execFileSync("git", ["-C", root, "config", key, value]);
  }
  const { bb, harness } = createFakePluginHost({ dataDir: root, pluginId: TAVERN.pluginId, experimental_callHostRpc: async () => null });
  const db = registerTavern(bb, TAVERN);
  const { questId } = createQuest(db, { kind, title: "Sample", shortName: "sample", mandate: "Read the fixtures",
    keeper: { name: "Thistle", threadId } }, 0);
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_test" }));
  const steer = vi.fn();
  harness.sdk.stub("threads.send", async input => {
    steer(input);
    return {} as never;
  });
  const entries = await harness.behavior.resolveProviderEnv("pi", { threadId, projectId: "proj_test", hostId: "host_test" });
  const env = { BB_SERVER_URL: "http://127.0.0.1", BB_THREAD_ID: threadId, ...Object.fromEntries(entries.map(({ name, value }) => [name, value])) };
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.pathname).toMatch(/^\/api\/v1\/plugins\/tavern\/rpc\/keeper\.(commit|delegate)$/);
    return Response.json({ result: await harness.behavior.callRpc(url.pathname.split("/").at(-1)!, JSON.parse(init.body as string)) });
  });
  vi.stubGlobal("fetch", fetch);
  function pi() {
    let call!: ToolCallHook, result!: ToolResultHook;
    tavernGuard({ on: (event, hook) => {
      if (event === "tool_call") call = hook as ToolCallHook;
      if (event === "tool_result") result = hook as ToolResultHook;
    } }, TAVERN, env);
    const run = async (command: string, id: string, status = 0) => {
      expect(await call({ toolName: "bash", input: { command }, toolCallId: id }, { cwd: root })).toBeUndefined();
      expect(spawnSync("bash", ["-c", command], { cwd: root }).status).toBe(status);
      await result({ toolCallId: id, isError: status !== 0, content: [] });
    };
    return Object.assign(run, { invoke: (toolName: string) => call({ toolName, input: {} }, { cwd: root }) });
  }
  const history = async (label = "Keeper made a commit") => (await harness.behavior.callRpc("quest.history", { questId }) as {
    rows: { label: string; text: string }[];
  }).rows.filter(row => row.label === label);
  const report = (token: string, rpc = "keeper.commit") => harness.behavior.callRpc(rpc, { threadId, token });
  return { db, questId, pi, history, steer, fetch, report, dispose: async () => {
    await harness.lifecycle.dispose();
    rmSync(root, { recursive: true, force: true });
  } };
}

afterEach(() => vi.unstubAllGlobals());

it.each(["quest", "outpost", "home"] as const)("records one readable delegation redirect in %s history", async kind => {
  const f = await fixture(kind);
  try {
    expect(await f.report("0".repeat(64), "keeper.delegate")).toEqual({ recorded: false });
    const tool = kind === "home" ? "tavern_start" : "tavern_hire";
    for (const name of ["spawn", "bb_workflow_run"]) {
      expect(await f.pi().invoke(name)).toMatchObject({ block: true, reason: expect.stringContaining(tool) });
    }
    expect(f.steer).not.toHaveBeenCalled();
    const history = await f.history("Keeper redirected to Tavern");
    expect(history).toMatchObject([{ text: `Thistle tried to start a helper outside Tavern. Tavern pointed them to ${tool}.` }]);
    expectPlainWords(history.map(({ text }) => text));
  } finally { await f.dispose(); }
});

it("silently steers once for an actual Keeper commit, and saves readable quest history", async () => {
  const f = await fixture();
  try {
    const run = f.pi();
    expect(await f.report("0".repeat(64))).toEqual({ recorded: false });
    await run("git status; echo 'git commit'; cat <<'EOF'\ngit commit\nEOF", "read");
    await run("git commit --dry-run", "dry-run", 1);
    await run("git commit -m 'No staged change' || true", "failed-commit");
    expect(f.fetch).not.toHaveBeenCalled();
    await run(`git status && ${commit} && false`, "first", 1);
    expect(f.steer).toHaveBeenCalledExactlyOnceWith({ threadId, mode: "steer-if-active",
      input: [{ type: "text", text: expect.stringContaining("Smith"), mentions: [], visibility: "agent-only" }] });
    await f.pi()(commit, "second");
    expect(f.steer).toHaveBeenCalledOnce();
    const history = await f.history();
    expect(history).toMatchObject([{ text: "Thistle made a commit without a Smith on the quest." }]);
    expectPlainWords(history.map(({ text }) => text));
  } finally { await f.dispose(); }
});

it.each(["active", "released"])("does not nudge when the quest has a %s Smith", async state => {
  const f = await fixture();
  try {
    insertWorker(f.db, { threadId: "thr_smith", questId: f.questId, name: "Finch", job: "smith", family: "test", brief: "Build" });
    if (state === "released") releaseWorker(f.db, f.questId, "thr_smith", 1);
    await f.pi()(commit, "smith");
    expect(f.steer).not.toHaveBeenCalled();
    expect(await f.history()).toEqual([]);
  } finally { await f.dispose(); }
});

it.each(["home", "outpost"] as const)("does not watch commits in a %s Keeper's thread", async kind => {
  const f = await fixture(kind);
  try {
    await f.pi()(commit, kind);
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.steer).not.toHaveBeenCalled();
    expect(await f.history()).toEqual([]);
  } finally { await f.dispose(); }
});
