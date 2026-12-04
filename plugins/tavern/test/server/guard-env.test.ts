import type { BbPluginApi, ExperimentalPluginProviderEnvContext, MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import { expect, it, vi } from "vitest";
import { TAVERN_LAB } from "../../src/plugin-id.ts";
import { registerGuardEnv } from "../../src/server/guard/env.ts";
import type { Database } from "../../src/store/db.ts";

function fixture() {
  let resolve: ((context: ExperimentalPluginProviderEnvContext) => unknown) | undefined;
  const install = vi.fn();
  const config = vi.fn(async () => ({ primaryHostId: "local" }));
  const bb = {
    providers: { experimental_contributeEnv: (provider: string, callback: typeof resolve) => {
      expect(provider).toBe("pi");
      resolve = callback;
    } },
    sdk: { system: { config } },
    server: { experimental_dataDir: "/tmp/guard-fixture" },
    hosts: { experimental_client: () => ({ call: install }) },
    log: { error: vi.fn() },
  } as unknown as BbPluginApi;
  const db = { prepare: () => ({ get: (id: string) => id === "thr_owned" ? { job: "smith" } : undefined }) } as unknown as Database;
  const prepare = registerGuardEnv(bb, db, TAVERN_LAB);
  return { prepare, resolve: resolve!, install, config };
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
  expect(install).toHaveBeenCalledTimes(3);
  expect(install).toHaveBeenLastCalledWith("installGuard", "tavern-lab", { hostId: "local", timeoutMs: 3_000 });
});

it("lets a thread Tavern doesn't manage start without asking the host anything", async () => {
  const { prepare, install, config } = fixture();
  const context = { thread: { id: "thr_other" }, project: { id: "example" }, host: { id: "local" },
    requestedExecution: { providerId: "pi" }, attempt: "start-turn" } as MessageDispatchHookContext;
  await expect(prepare(context)).resolves.toBeUndefined();
  expect(config).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
});
