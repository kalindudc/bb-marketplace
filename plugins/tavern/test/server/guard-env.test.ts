import type { BbPluginApi, ExperimentalPluginProviderEnvContext, MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { TAVERN_LAB } from "../../src/plugin-id.ts";
import { registerGuardEnv } from "../../src/server/guard/env.ts";
import { openDatabase, type Database } from "../../src/store/db.ts";
import { createQuest } from "../../src/store/quests.ts";

function fixture() {
  let resolve: ((context: ExperimentalPluginProviderEnvContext) => unknown) | undefined;
  const install = vi.fn();
  const config = vi.fn(async () => ({ primaryHostId: "local" }));
  const get = vi.fn(async ({ threadId }: { threadId: string }) => makeThreadResponse({ id: threadId }));
  const bb = {
    events: { on: vi.fn() },
    providers: { experimental_contributeEnv: (provider: string, callback: typeof resolve) => {
      expect(provider).toBe("pi");
      resolve = callback;
    } },
    sdk: { system: { config }, threads: { get } },
    server: { experimental_dataDir: "/tmp/guard-fixture" },
    hosts: { experimental_client: () => ({ call: install }) },
    log: { error: vi.fn() },
  } as unknown as BbPluginApi;
  const db = {
    prepare: (sql: string) => ({
      get: (id: string) => !sql.includes("setup_threads") && id === "thr_owned" ? { job: "smith" } : undefined,
      pluck: () => ({ get: () => undefined }),
    }),
    transaction: (fn: unknown) => fn,
  } as unknown as Database;
  const prepare = registerGuardEnv(bb, db, TAVERN_LAB);
  return { prepare, resolve: resolve!, install, config, get };
}

it("contributes a guard directory only to owned threads on the server host", async () => {
  const { resolve } = fixture();
  const context = { projectId: "example", hostId: "local", threadId: "thr_owned" };
  expect(await resolve(context)).toEqual([{
    name: "TAVERN_LAB_GUARD", value: "/tmp/guard-fixture/plugins/tavern-lab/guard/thr_owned", reason: "Tavern local Pi hold",
  }]);
  for (const different of [{ threadId: null }, { threadId: "thr_other" }, { hostId: "remote" }]) {
    expect(await resolve({ ...context, ...different })).toEqual([]);
  }
});

it("rejects a local Pi start when installation fails, without installing on other hosts or harnesses", async () => {
  const { prepare, install } = fixture();
  install.mockRejectedValueOnce(new Error("Existing shim is unmarked"));
  const context = { thread: { id: "thr_owned" }, project: { id: "example" }, host: { id: "local" },
    requestedExecution: { providerId: "pi" }, attempt: "start-turn" } as MessageDispatchHookContext;
  expect(await prepare(context)).toMatchObject({ action: "reject", message: expect.stringContaining("could not install") });
  await expect(prepare(context)).resolves.toBeUndefined();
  await expect(prepare({ ...context, host: null, environmentIntent: null })).resolves.toBeUndefined();
  expect(await prepare({ ...context, attempt: "join-turn" })).toBeUndefined();
  expect(await prepare({ ...context, requestedExecution: { ...context.requestedExecution, providerId: "codex" } })).toBeUndefined();
  expect(await prepare({ ...context, host: { ...context.host!, id: "remote" } })).toBeUndefined();
  expect(install).toHaveBeenCalledTimes(2);
  expect(install).toHaveBeenLastCalledWith("installGuard", "tavern-lab", { hostId: "local", timeoutMs: 3_000 });
});

it("lets a thread Tavern doesn't manage start without asking the host anything", async () => {
  const { prepare, install, config, get } = fixture();
  const context = { thread: { id: "thr_other" }, project: { id: "example" }, host: { id: "local" },
    requestedExecution: { providerId: "pi" }, attempt: "start-turn" } as MessageDispatchHookContext;
  await expect(prepare(context)).resolves.toBeUndefined();
  expect(config).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

it("contributes a distinct local guard directory to a descendant and records its quest", async () => {
  const { bb, harness } = createFakePluginHost();
  const db = openDatabase(bb.storage);
  const { questId } = createQuest(db, { kind: "quest", shortName: "child", title: "Child", mandate: "Check",
    keeper: { name: "Keeper", threadId: "thr_owned" } }, 0);
  const get = vi.fn(async ({ threadId }: { threadId: string }) => makeThreadResponse({
    id: threadId, parentThreadId: threadId === "thr_child" ? "thr_mid" : "thr_owned",
  }));
  let resolve: ((context: ExperimentalPluginProviderEnvContext) => unknown) | undefined;
  const stub = { events: { on: vi.fn() }, providers: { experimental_contributeEnv: (_provider: string, handler: typeof resolve) => { resolve = handler; } },
    sdk: { system: { config: async () => ({ primaryHostId: "local" }) }, threads: { get } },
    server: { experimental_dataDir: "/tmp/guard-fixture" }, hosts: { experimental_client: () => ({ call: vi.fn() }) },
  } as unknown as BbPluginApi;
  try {
    registerGuardEnv(stub, db, TAVERN_LAB);
    const context = { projectId: "example", hostId: "local", threadId: "thr_child" };
    expect(await resolve!(context)).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "TAVERN_LAB_GUARD", value: "/tmp/guard-fixture/plugins/tavern-lab/guard/thr_child" }),
      expect.objectContaining({ name: "TAVERN_LAB_GUARD_QUEST", value: questId }),
    ]));
    expect(get.mock.calls.map(([{ threadId }]) => threadId)).toEqual(["thr_child", "thr_mid"]);
    await resolve!(context);
    expect(get).toHaveBeenCalledTimes(2);
  } finally {
    await harness.lifecycle.dispose();
  }
});
