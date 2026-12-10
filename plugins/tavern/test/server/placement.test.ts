import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { resolveThreadIdentity } from "../../src/server/identity.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";

const rule = { id: "fixture", jobs: ["smith", "warden"], projects: ["proj_test"], environmentProvider: "fixture-checkout",
  environmentInputs: { branch: "{branch}" } };
const remote = { ...rule, machineProvider: "fixture-machine" };

const byRepo = { ...remote, projects: undefined, repos: ["code.example/team/repo"] };

async function fixture(rules: unknown = [rule]) {
  const hostRpc = vi.fn(async () => null as never);
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, experimental_callHostRpc: hostRpc });
  const warn = vi.spyOn(bb.log, "warn");
  const db = registerTavern(bb, TAVERN);
  const keeper = makeThreadResponse({ id: "thr_keeper", providerId: "pi", projectId: "proj_test" });
  const { questId } = createQuest(db, { kind: "quest", title: "Test", shortName: "test", mandate: "Test",
    keeper: { name: "Wren", threadId: keeper.id } }, 0);
  const worker = makeThreadResponse({ id: "thr_worker", parentThreadId: keeper.id, providerId: "pi",
    projectId: keeper.projectId, originPluginId: TAVERN.pluginId, environmentId: "env_worker", archivedAt: null });
  harness.sdk.stub("threads.get", async ({ threadId }) => threadId === keeper.id ? keeper : worker);
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_main" }) as never);
  harness.sdk.stub("environments.get", async () => ({ path: "/fixture", projectId: keeper.projectId, hostId: "host_main",
    isGitRepo: true, branchName: "scratch/smith" }) as never);
  harness.sdk.stub("threads.stop", async () => ({ ok: true }) as never);
  harness.sdk.stub("threads.experimental_listCascade", async () => ({ threads: [{ threadId: worker.id, cascadeThreadIds: [] }] }));
  harness.sdk.stub("threads.experimental_listDescendants", async () => ({ threads: [{ threadId: worker.id, descendantIds: [] }] }));
  const archive = vi.fn(async () => { worker.archivedAt = 1; return { ok: true, archivedThreadIds: [worker.id] } as const; });
  harness.sdk.stub("threads.archive", archive);
  const dispatch = async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
    const environment = input.environment;
    const decision = await harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread: worker, attempt: "start-turn", requestedExecution: { providerId: "pi" },
      experimental_submission: { pluginId: TAVERN.pluginId, data: input.pluginSubmission!.data },
      environmentIntent: environment?.type === "provider" && environment.machine
        ? { kind: "provider", environmentProviderId: environment.environmentProviderId, inputs: environment.inputs, machine: environment.machine } : null,
    }));
    expect(decision).not.toMatchObject({ action: "reject" });
    expect(resolveThreadIdentity(db, worker.id)).toMatchObject({ job: "smith" });
  };
  const spawn = vi.fn(async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
    await dispatch(input);
    return worker;
  });
  harness.sdk.stub("threads.spawn", spawn);
  expect((await harness.behavior.runCli(["settings", "set", "placementRules=" + JSON.stringify(rules)])).exitCode).toBe(0);
  const call = (tool: string, input: object) => harness.behavior.callAgentTool(`tavern_${tool}`, input, { threadId: keeper.id });
  return { bb, harness, hostRpc, warn, db, worker, questId, archive, call, spawn, dispose: () => harness.lifecycle.dispose() };
}

it("previews without spawning, then binds a new-machine worker before execution and records the remote posture", async () => {
  const f = await fixture([remote]);
  try {
    const preview = await f.harness.behavior.runCli(["placement", "check", "--json", "--job", "smith", "--project", "proj_test",
      "--quest", f.questId, "--name", "Fen"]);
    expect(preview.exitCode).toBe(0);
    expect(JSON.parse(preview.stdout!)).toMatchObject({ rule: "fixture", branch: `tavern/${f.questId}-test-fen`,
      environment: { machine: { type: "new" } } });
    await expect(f.call("hire", { job: "smith", brief: "Make", environment: "" })).rejects.toThrow(/environment/);
    expect(f.spawn).not.toHaveBeenCalled();
    const setNames = (name: string) => f.harness.behavior.runCli(["settings", "set", "smithNames=" + JSON.stringify([name])]);
    expect((await setNames("Fen")).exitCode).toBe(0);
    await f.call("hire", { job: "smith", brief: "Make" });
    expect(f.spawn.mock.calls[0][0].environment).toMatchObject({ type: "provider", machine: {
      type: "new", machineProviderId: "fixture-machine" }, inputs: { branch: `tavern/${f.questId}-test-fen` } });
    const detail = f.db.prepare("SELECT detail FROM history WHERE kind = 'worker-hired'").pluck().get();
    expect(detail).toMatch(/placed by rule fixture.*held by the machine's own policy/);
    expect(f.hostRpc).not.toHaveBeenCalled();
    f.hostRpc.mockResolvedValue({ head: "a".repeat(40), origin: "git@github.com:example/preview.git" } as never);
    f.harness.sdk.stub("environments.get", async () => ({
      path: "/fixture", projectId: "proj_test", hostId: "host_remote", isGitRepo: true, branchName: null,
      environmentProviderSelection: { machine: { type: "new", machineProviderId: "fixture-machine" } },
    }) as never);
    f.harness.sdk.stub("hosts.experimental_listProviders", async () => [{ id: "fixture-machine", displayName: "Preview machine" }] as never);
    expect(await f.harness.behavior.callRpc("quest.details", { questId: f.questId })).toMatchObject({
      workers: [{ placement: { label: "checkout at aaaaaaa · Preview machine", remote: true, forge: "GitHub" } }],
    });
    expect(f.hostRpc).toHaveBeenCalledWith(expect.objectContaining({ method: "checkoutInfo", hostId: "host_remote" }));
    expect((await setNames("Fen-")).exitCode).toBe(0);
    await expect(f.call("hire", { job: "smith", brief: "Repeated branch" })).rejects.toThrow(/already used this branch/);
    expect(f.spawn).toHaveBeenCalledOnce();
  } finally { await f.dispose(); }
});

it("previews and hires a placed worker using the project's recorded repository", async () => {
  const f = await fixture([byRepo]);
  const get = vi.fn(async () => ({ gitRemoteUrl: "git@CODE.example:team/repo.git" }) as never);
  f.harness.sdk.stub("projects.get", get);
  try {
    const preview = await f.harness.behavior.runCli(["placement", "check", "--json", "--job", "smith", "--project", "proj_test"]);
    expect(preview.exitCode).toBe(0);
    expect(JSON.parse(preview.stdout!)).toMatchObject({ rule: "fixture" });
    await f.call("hire", { job: "smith", brief: "Make" });
    expect(f.spawn.mock.calls[0][0].environment).toMatchObject({ machine: { type: "new" } });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledWith({ projectId: "proj_test" });
  } finally { await f.dispose(); }
});

it.each(["unavailable", "missing", "invalid"])("skips repo matches when the project remote is %s and logs why", async (reason) => {
  const f = await fixture([byRepo, { ...byRepo, id: "another" }]);
  const get = vi.fn(async () => {
    if (reason === "unavailable") throw new Error("do not log this private error");
    return { gitRemoteUrl: reason === "missing" ? null : "/tmp/repo" } as never;
  });
  f.harness.sdk.stub("projects.get", get);
  try {
    await f.call("hire", { job: "smith", brief: "Make" });
    expect(f.spawn.mock.calls[0][0].environment).toMatchObject({ type: "host", hostId: "host_main" });
    expect(get).toHaveBeenCalledOnce();
    expect(f.warn).toHaveBeenCalledOnce();
    expect(f.warn).toHaveBeenCalledWith(expect.stringMatching(/placement.*proj_test.*remote/i));
    expect(f.warn.mock.calls.flat().join(" ")).not.toContain("do not log");
  } finally { await f.dispose(); }
});

it.each(["local", "env_override"])("uses the explicit %s override, never the matching machine rule", async (environment) => {
  const f = await fixture([byRepo]);
  const get = vi.fn(async () => ({ gitRemoteUrl: "https://code.example/team/repo" }) as never);
  f.harness.sdk.stub("projects.get", get);
  try {
    await f.call("hire", { job: "smith", brief: "Make", environment });
    expect(get).not.toHaveBeenCalled();
    expect(f.spawn.mock.calls[0][0].environment).toMatchObject(environment === "local"
      ? { type: "host", hostId: "host_main" } : { type: "reuse", environmentId: environment });
    expect(f.hostRpc).toHaveBeenCalledWith(expect.objectContaining({ method: "installGuard" }));
  } finally { await f.dispose(); }
});

it("keeps a provider error and never retries against the main host", async () => {
  const f = await fixture([remote]);
  try {
    f.spawn.mockRejectedValue(new Error("Machine capacity exhausted"));
    await expect(f.call("hire", { job: "smith", brief: "Make" })).rejects.toThrow("Machine capacity exhausted");
    expect(f.spawn).toHaveBeenCalledTimes(1);
    expect(f.spawn.mock.calls[0][0].environment).toMatchObject({ machine: { type: "new" } });
  } finally { await f.dispose(); }
});

it("keeps native rule arrays in the confirmation, persisted value and TOML round trip", async () => {
  const f = await fixture();
  const cli = (...args: string[]) => f.harness.behavior.runCli(["settings", ...args]);
  const rpc = (method: string, input: unknown) => f.harness.behavior.callRpc(`settings.${method}`, input);
  const getRules = async () => JSON.parse((await cli("get", "placementRules")).stdout!);
  try {
    const invalid = await f.harness.behavior.runCli(["settings", "set", "placementRules=" + JSON.stringify([rule, rule])],
      { threadId: f.worker.id });
    expect(invalid.exitCode).not.toBe(0);
    expect(invalid.stderr).toContain("unique ID");
    expect(await rpc("pending", { threadId: f.worker.id })).toEqual([]);

    const invalidRule = { ...rule, projects: undefined };
    await expect(rpc("write", { key: "placementRules", before: [rule], value: [invalidRule] })).rejects.toThrow(/project ID or repository/);
    const repoRule = { ...rule, repos: ["code.example/team/repo"] };
    const result = await f.harness.behavior.runCli(["settings", "set", "placementRules=" + JSON.stringify([repoRule])],
      { threadId: f.worker.id });
    expect(result.exitCode).toBe(0);
    const { confirmation, changed } = JSON.parse(result.stdout!);
    expect(confirmation).toEqual(expect.any(String));
    const change = { key: "placementRules", before: [rule], after: [repoRule] };
    expect(changed).toEqual([change]);
    expect(await rpc("pending", { threadId: f.worker.id })).toMatchObject([{ id: confirmation, changes: [change] }]);
    expect(await getRules()).toEqual([rule]);
    await f.call("hire", { job: "smith", brief: "Make" });
    expect(f.spawn.mock.calls[0][0].environment).toMatchObject({ machine: { type: "existing" } });

    await rpc("answer", { id: confirmation, version: 1, answer: { action: "approve" } });
    expect(await getRules()).toEqual([repoRule]);
    const toml = (await cli("export")).stdout!;
    expect(toml).toContain("[[forges.placementRules]]");
    expect(toml).toContain('repos = [ "code.example/team/repo" ]');
    expect((await cli("reset", "placementRules")).exitCode).toBe(0);
    const preview = JSON.parse((await cli("import", "--toml", toml, "--apply")).stdout!);
    expect(preview).toMatchObject({ applied: true, changed: [{ ...change, before: [] }] });
    expect(await getRules()).toEqual([repoRule]);

    const userRules = [{ ...repoRule, model: " fixture/model " }];
    await expect(rpc("write", { key: "placementRules", before: [repoRule], value: userRules })).resolves.toBeDefined();
    expect(await getRules()).toEqual(userRules);
  } finally { await f.dispose(); }
});

it("keeps the local guard and refuses release and close on dirty placed work, then archives a clean worker once", async () => {
  const f = await fixture();
  try {
    await f.call("hire", { job: "smith", brief: "Make" });
    expect(f.hostRpc).toHaveBeenCalledWith(expect.objectContaining({ method: "installGuard" }));
    f.hostRpc.mockResolvedValueOnce({ status: "dirty" } as never).mockResolvedValueOnce({ status: "dirty" } as never);
    await expect(f.call("release", { threadId: f.worker.id })).rejects.toThrow(/uncommitted/);
    await expect(f.call("close", { summary: "Done", doneWhen: [], notDone: "Nothing" })).rejects.toThrow(/uncommitted/);
    expect(f.archive).not.toHaveBeenCalled();
    expect(f.db.prepare("SELECT state FROM workers WHERE thread_id = ?").pluck().get(f.worker.id)).toBe("active");
    expect(f.db.prepare("SELECT state FROM quests WHERE quest_id = ?").pluck().get(f.questId)).toBe("open");
    f.hostRpc.mockResolvedValue({ status: "clean", tree: "b".repeat(40) } as never);
    await f.call("release", { threadId: f.worker.id });
    await f.call("release", { threadId: f.worker.id });
    expect(f.archive).toHaveBeenCalledTimes(1);
  } finally { await f.dispose(); }
});
