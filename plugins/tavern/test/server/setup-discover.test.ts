import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { discoverSetup } from "../../src/server/setup.ts";
import { defaultSettings } from "../../src/core/settings.ts";

it("discovers sources, remote hosts, environments, machines and Pi models without running command profiles", async () => {
  const { bb, harness } = createFakePluginHost();
  const run = vi.fn((_program: string, _cwd: string, args: readonly string[]) =>
    args[0] === "--version" ? "fixture version 1" : "example.com");
  harness.sdk.stub("projects.list", async () => [{ id: "proj_dev", name: "Dev", kind: "project",
    gitRemoteUrl: "https://user:secret@example.com/team/repo.git?token=hidden",
    sources: [{ path: "/repo", hostId: "host_main", isDefault: true }] }] as never);
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_main" }) as never);
  harness.sdk.stub("environments.list", async () => [{ projectId: "proj_dev", path: "/repo", hostId: "host_main", defaultBranch: "main" }] as never);
  harness.sdk.stub("environments.listProviders", async ({ hostId, projectId }) => {
    if (hostId && !projectId) throw new Error("hostId requires projectId");
    return hostId ? [{ id: "local" }] as never : [{ id: "remote", machineProviderId: "remote-machine" }] as never;
  });
  harness.sdk.stub("hosts.experimental_listProviders", async () => [{ id: "remote-machine" }] as never);
  harness.sdk.stub("providers.models", async () => ({ models: [{ id: "demo", model: "fixture/demo",
    displayName: "Demo", isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "low" }] }] }) as never);
  try {
    const result = await discoverSetup(bb, { ...defaultSettings(),
      forgeProfiles: [{ id: "fixture", kind: "command", program: "private-cli", remotes: ["example.com/team/*"], sends: ["change comment"] }] }, {}, run);
    expect(result).toMatchObject({
      projects: [{ id: "proj_dev", remotes: ["example.com"], repos: [{ path: "/repo", defaultBranch: "main" }] }],
      environments: [{ id: "local" }, { id: "remote" }], machines: [{ id: "remote-machine" }],
      pi: { models: [{ model: "fixture/demo", isDefault: true, reasoning: ["low"] }] },
      forges: [{ id: "github", installed: true }, { id: "gitlab", installed: true }, { id: "fixture", installed: "not-probed" }],
    });
    expect(JSON.stringify(result)).not.toMatch(/secret|token=hidden/);
    expect(run.mock.calls.map(([program, , args]) => [program, args])).toEqual([
      ["gh", ["--version"]], ["gh", ["auth", "status"]], ["glab", ["--version"]], ["glab", ["auth", "status"]],
    ]);
    const none = await discoverSetup(bb, defaultSettings(), {}, () => undefined);
    expect(none.forges.filter(row => row.installed)).toEqual([]);
  } finally { await harness.lifecycle.dispose(); }
});
