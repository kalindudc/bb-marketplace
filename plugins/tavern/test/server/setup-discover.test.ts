import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { discoverSetup } from "../../src/server/setup.ts";
import { defaultSettings } from "../../src/core/settings.ts";

async function fixture(verify: (f: Awaited<ReturnType<typeof discoverSetup>>, run: ReturnType<typeof vi.fn>) => void) {
  const { bb, harness } = createFakePluginHost();
  const contexts = [...Array.from({ length: 64 }, (_, i) => `service-${i}`),
    "a-sandbox2-a", "b-staging-a", "kind-local", "production-staging", "unknown-sb"];
  const run = vi.fn((program: string, _cwd: string, args: readonly string[]) => {
    if (program === "git") return "upstream\tgit@code.example:team/repo.git (fetch)\nbackup\thttps://user:secret@github.com/team/repo.git?token=hidden (push)";
    if (program === "kubectl") return contexts.join("\n");
    if (program === "gh" && args.join(" ") === "auth status") return [
      "github.com", "  ✓ Logged in to github.com account fixture", "  - Token: do-not-print-secret",
      "enterprise.example", "  X Failed to log in to enterprise.example account fixture",
    ].join("\n");
  });
  harness.sdk.stub("projects.list", async () => [
    { id: "proj_personal", name: "Personal", kind: "personal", sources: [] },
    { id: "proj_dev", name: "Dev", kind: "project", gitRemoteUrl: "https://user:secret@code.example/team/repo.git?token=hidden",
      sources: [{ path: "/repo", hostId: "host_main", isDefault: true }] },
    { id: "proj_enterprise", name: "Enterprise", kind: "project", gitRemoteUrl: "https://other.example/team/repo", sources: [] },
    { id: "proj_copy", name: "Copy", kind: "project", gitRemoteUrl: "git@CODE.example:team/repo.git", sources: [] },
  ] as never);
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_main" }) as never);
  harness.sdk.stub("environments.list", async () => [{ projectId: "proj_dev", path: "/repo", hostId: "host_main", defaultBranch: "main" }] as never);
  harness.sdk.stub("environments.listProviders", async ({ hostId, projectId }) => {
    if (hostId && !projectId) throw new Error("hostId requires projectId");
    if (!hostId && projectId === "proj_dev") return [{ id: "remote-checkout", machineProviderId: "remote-machine", label: "Remote checkout" }] as never;
    return [{ id: "local" }] as never;
  });
  harness.sdk.stub("hosts.experimental_listProviders", async () => [{ id: "remote-machine" }] as never);
  harness.sdk.stub("providers.models", async () => ({ models: [{ id: "demo", model: "fixture/demo",
    displayName: "Demo", isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "low" }] }] }) as never);
  const settings = { ...defaultSettings(),
    forgeProfiles: [{ id: "fixture", kind: "command" as const, program: "private-cli", remotes: ["code.example/team/*"], sends: ["change comment"], state: "/tools/state" }],
    placementRules: [
      { id: "makers", jobs: ["smith" as const], projects: ["proj_dev"], environmentProvider: "remote-checkout", machineProvider: "remote-machine" },
      { id: "checkers", jobs: ["warden" as const], repos: ["code.example/team/repo"], environmentProvider: "private-checkout", machineProvider: "remote-machine" },
    ],
    notesCommand: "/tools/notes", ravenSource: "/tools/raven",
  };
  try {
    verify(await discoverSetup(bb, settings, {}, {
      run, executable: (path: string) => ["/tools/notes", "/tools/raven", "/tools/state", "gh", "private-cli"].includes(path) ? "executable" : "missing",
      review: async () => () => [
        { key: "notesCommand", path: "/tools/notes", before: { sha256: "a", mode: 0o700 }, after: { sha256: "a", mode: 0o700 } },
        { key: "ravenSource", path: "/tools/raven", before: { sha256: "a", mode: 0o700 }, after: { sha256: "b", mode: 0o700 } },
        { key: "forgeProfiles", path: "/tools/state", before: null, after: { sha256: "a", mode: 0o700 } },
      ],
    }), run);
  } finally { await harness.lifecycle.dispose(); }
}

it("reports all project remotes without credentials, and identifies which profile claims them", () => fixture(result => {
  expect(result.projects.find(row => row.id === "proj_dev")).toMatchObject({
    remotes: ["code.example", "github.com"], remoteUrls: expect.arrayContaining(["ssh://code.example/team/repo.git", "https://github.com/team/repo.git"]),
    repos: [{ path: "/repo", defaultBranch: "main" }],
  });
  expect(result.unclaimed).toEqual(["other.example"]);
  expect(result.unclaimed).not.toContain("code.example");
  expect(JSON.stringify(result)).not.toMatch(/secret|token=hidden/);
}));

it("finds projects for a repository rule and suggests a shared repository selector", () => fixture(result => {
  expect(result.placementRules).toEqual([
    expect.objectContaining({ id: "makers", projects: ["proj_dev"] }),
    expect.objectContaining({ id: "checkers", projects: ["proj_dev", "proj_copy"] }),
  ]);
  expect(result.sharedRepositories).toEqual([{ repo: "code.example/team/repo", projects: ["proj_dev", "proj_copy"] }]);
}));

it("checks built-in forge sign-in by host without executing a configured command", () => fixture((result, run) => {
  expect(result.forges).toMatchObject([
    { id: "github", installed: true, hosts: expect.arrayContaining([{ host: "github.com", authed: true }, { host: "enterprise.example", authed: false }]) },
    { id: "gitlab", installed: false },
    { id: "fixture", installed: true, hosts: [{ host: "code.example", authed: "unknown" }] },
  ]);
  expect(run.mock.calls.every(([program]) => !["private-cli", "/tools/state", "/tools/notes", "/tools/raven"].includes(program))).toBe(true);
}));

it("reads executable and pin status for notes, ravens and forge scripts", () => fixture(result => {
  expect(result.programs).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: "/tools/notes", status: "executable", pin: "current" }),
    expect.objectContaining({ path: "/tools/raven", status: "executable", pin: "changed" }),
    expect.objectContaining({ path: "/tools/state", status: "executable", pin: "not-pinned" }),
  ]));
}));

it("includes project-specific and configured-only placement providers and Pi models", () => fixture(result => {
  expect(result).toMatchObject({
    environments: expect.arrayContaining([
      { id: "local" }, expect.objectContaining({ id: "remote-checkout", machineProviderId: "remote-machine" }),
      { id: "private-checkout", machineProviderId: "remote-machine", configuredOnly: true },
    ]),
    machines: [{ id: "remote-machine" }],
    pi: { models: [{ model: "fixture/demo", isDefault: true, reasoning: ["low"] }] },
  });
}));

it("reads every cluster context and classifies names conservatively without reading credentials", () => fixture((result, run) => {
  expect(result.clusterContexts).toHaveLength(69);
  expect(result.clusterContexts).toEqual(expect.arrayContaining([
    { name: "a-sandbox2-a", kind: "sandbox" }, { name: "kind-local", kind: "sandbox" },
    { name: "b-staging-a", kind: "staging" }, { name: "production-staging", kind: "production" },
    { name: "unknown-sb", kind: "production" },
  ]));
  expect(run.mock.calls.filter(([program]) => program === "kubectl").map(([, , args]) => args)).toEqual([["config", "get-contexts", "-o", "name"]]);
}));
