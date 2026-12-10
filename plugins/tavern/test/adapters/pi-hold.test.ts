import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import guard, { type ToolCallHook } from "../../adapters/pi/extension.ts";
import { writeGuardPolicy } from "../../src/guard/policy-file.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { invocationDigest } from "../../src/core/act.ts";
import { matchToolCall } from "../../src/core/matcher.ts";
import { grantDirectory, grantUsed, issueGrant, readGuardRecords, recordGuardCall, writePauseMarker } from "../../src/guard/grants-file.ts";
import { ensureGuardInstalled } from "../../src/host/guard-install.ts";
import { TAVERN_LAB } from "../../src/plugin-id.ts";
import { fakeNames, scratchRepo } from "../fixtures/scratch.ts";

const threadId = "thr_test001", otherThread = "thr_test002";
const apply = "kubectl --context prod-x apply -f x.yaml";
let root: string, data: string, dir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tavern-hold-"));
  data = join(root, "data");
  dir = grantDirectory(data, threadId);
  mkdirSync(dir, { recursive: true });
  writeGuardPolicy(data, defaultSettings());
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function hook(env: NodeJS.ProcessEnv = { [TAVERN_LAB.guardVariable]: dir, BB_THREAD_ID: threadId }) {
  let callback: ToolCallHook | undefined;
  guard({ on(name, call) { if (name === "tool_call") callback = call as ToolCallHook; } }, TAVERN_LAB, env);
  return callback;
}

function bash(call: ToolCallHook = hook()!, command = apply, cwd = root) {
  const result = call({ toolName: "bash", input: { command } }, { cwd });
  if (result instanceof Promise) throw new Error("These fixtures do not configure the work guard RPC.");
  return result;
}

function grant(command = apply, actor = threadId, cwd = root, expiresAt = Date.now() + 60_000) {
  const matched = matchToolCall("bash", { command }, { cwd });
  if (matched.kind === "none") throw new Error("Expected a match");
  return issueGrant(dir, { threadId: actor, digest: matched.act.digest, expiresAt });
}

it("records the successful draft URL with the pre-call timestamp before notifying bb", async () => {
  const variable = TAVERN_LAB.guardVariable;
  let call: ToolCallHook | undefined;
  let result: ((event: { toolCallId: string; isError: boolean; content: { type: "text"; text: string }[] }) => Promise<void>) | undefined;
  const url = "https://github.com/team/app/pull/42";
  const rpc = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    expect(readGuardRecords(dir).at(-1)).toMatchObject({ decision: "recorded", draftUrl: url });
    return new Response(JSON.stringify({ result: { allowed: true } }));
  });
  try {
    guard({ on(name, callback) {
      if (name === "tool_call") call = callback as ToolCallHook;
      if (name === "tool_result") result = callback as typeof result;
    } }, TAVERN_LAB, { [variable]: dir, [variable + "_STANDING"]: "a".repeat(64),
      BB_SERVER_URL: "http://127.0.0.1:1", BB_THREAD_ID: threadId });
    const input = { toolName: "bash", input: { command: "gh pr create --draft" } };
    const finish = (toolCallId: string, isError: boolean) => result!({ toolCallId, isError, content: [{ type: "text", text: url }] });
    await call!({ ...input, toolCallId: "failed" }, { cwd: root });
    await finish("failed", true);
    expect(readGuardRecords(dir)).toHaveLength(1);
    await call!({ ...input, toolCallId: "successful" }, { cwd: root });
    const before = readGuardRecords(dir).at(-1)!;
    await finish("successful", false);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(readGuardRecords(dir).at(-1)).toMatchObject({ ...before, draftUrl: url });
  } finally { rpc.mockRestore(); }
});

it.each(["spawn", "bb_workflow_run", "subagent", "Task", "Agent"])("blocks %s for each Keeper role but not for a worker", async toolName => {
  const env = { [TAVERN_LAB.guardVariable]: dir, BB_THREAD_ID: threadId };
  const invoke = (keeper?: string) => hook({ ...env, [TAVERN_LAB.guardVariable + "_KEEPER"]: keeper })!(
    { toolName, input: {} }, { cwd: root },
  );
  expect(await invoke()).toBeUndefined();
  for (const role of ["quest", "outpost", "home"]) {
    const tool = role === "home" ? "lab_start" : "lab_hire";
    expect(await invoke(role)).toMatchObject({ block: true, reason: expect.stringContaining(tool) });
  }
});

it("leaves Tavern tools and unrelated tools available to Keepers", async () => {
  const call = hook({ [TAVERN_LAB.guardVariable]: dir, BB_THREAD_ID: threadId, [TAVERN_LAB.guardVariable + "_KEEPER"]: "quest" })!;
  for (const toolName of ["lab_hire", "lab_tell", "lab_release", "lab_start", "journal", "show_minion", "TaskList"]) {
    expect(await call({ toolName, input: {} }, { cwd: root })).toBeUndefined();
  }
});

it("refuses edits and shell writes to every pinned program without blocking other files", () => {
  const paths = ["probe", "reader", "reply", "ack", "forge"].map(name => join(root, name));
  writeGuardPolicy(data, defaultSettings(), paths);
  const call = hook()!;
  for (const path of paths) {
    expect(call({ toolName: "edit", input: { path } }, { cwd: root })).toMatchObject({ block: true });
    expect(bash(call, `cp incoming "${path}"`)).toMatchObject({ block: true });
  }
  expect(bash(call, "cp incoming unrelated")).toBeUndefined();
});

it("stops rather than running under missing or corrupted forge rules", () => {
  const file = join(data, "forge-guard.json");
  writeFileSync(file, "{malformed");
  expect(bash(undefined, "forgecli anything")).toMatchObject({ block: true, reason: expect.stringContaining("forge guard rules") });
  rmSync(file);
  expect(bash(undefined, "forgecli anything")).toMatchObject({ block: true, reason: expect.stringContaining("forge guard rules") });
});

it("holds with one actionable line, and records the exact call", () => {
  expect(bash()).toEqual({ block: true, reason: expect.stringMatching(/^Tavern held .*: call lab_grant .*review \{change, why, undo\}/) });
  expect(readGuardRecords(dir)).toMatchObject([{ threadId, decision: "held", match: {
    kind: "production", target: "prod-x", act: { input: { command: apply }, cwd: root },
  } }]);
});

it("allows only one process to claim the same grant", async () => {
  const matched = matchToolCall("bash", { command: apply }, { cwd: root });
  if (matched.kind === "none") throw new Error("Expected a match");
  const id = grant();
  const module = new URL("../../src/guard/grants-file.ts", import.meta.url).href;
  const script = `import { claimGrant } from ${JSON.stringify(module)};
    console.log(claimGrant(...process.argv.slice(1)) ?? 'held');`;
  const run = () => promisify(execFile)(process.execPath,
    ["--input-type=module", "-e", script, dir, threadId, matched.act.digest]);
  const outcomes = (await Promise.all([run(), run()])).map(({ stdout }) => stdout.trim());
  expect(outcomes.sort()).toEqual([id, "held"].sort());
});

it("uses a grant for the original command and working directory once", () => {
  const id = grant();
  expect(bash(undefined, apply.replace("x.yaml", "y.yaml"))).toMatchObject({ block: true });
  expect(bash(undefined, apply, join(root, "other"))).toMatchObject({ block: true });
  expect(bash()).toBeUndefined();
  expect(bash()).toMatchObject({ block: true });
  expect(readGuardRecords(dir).map(({ decision, grantId }) => [decision, grantId])).toEqual([
    ["held", undefined], ["held", undefined], ["granted", id], ["held", undefined],
  ]);
});

it.each([
  ["another actor", otherThread, () => Date.now() + 60_000],
  ["an expired grant", threadId, () => Date.now() - 1],
] as const)("will not accept %s", (_description, actor, expiry) => {
  grant(apply, actor, root, expiry());
  expect(bash()).toMatchObject({ block: true });
});

it("records why an expired grant was refused at use", () => {
  const id = grant(apply, threadId, root, Date.now() - 1);
  expect(bash()).toMatchObject({ block: true });
  expect(readGuardRecords(dir)).toMatchObject([
    { decision: "refused-at-use", grantId: id, reason: "The one-time approval expired." },
  ]);
  expect(grantUsed(dir, id)).toBe(false);
});

it("refuses a changed resolution of the same invocation without using the approval", () => {
  const match = matchToolCall("bash", { command: apply }, { cwd: root });
  if (match.kind === "none") throw new Error("Expected a production match");
  const id = issueGrant(dir, { threadId, digest: "1".repeat(64), invocation: invocationDigest(match.act), expiresAt: Date.now() + 60000 });
  expect(bash()).toMatchObject({ block: true });
  expect(readGuardRecords(dir)).toMatchObject([
    { decision: "refused-at-use", grantId: id, reason: "The resolved act changed since approval." },
  ]);
  expect(grantUsed(dir, id)).toBe(false);
});

it.each(["tofu force-unlock x", "terraform plan"])("refuses %s even with a grant", (command) => {
  grant(command);
  const blocked = bash(undefined, command);
  expect(blocked).toMatchObject({ block: true });
  if (command.endsWith(" plan")) expect(blocked?.reason).toContain("TF_CLI_ARGS_plan=-lock=false terraform plan -lock=false");
  expect(readGuardRecords(dir)).toMatchObject([{ decision: "refused" }]);
});

it("refuses direct writes to its own data and resolves symlinks, without refusing reads or BB messages", () => {
  const call = hook()!;
  symlinkSync(data, join(root, "alias"));
  expect(call({ toolName: "write", input: { path: "alias/guard/new", content: "test" } }, { cwd: root })).toMatchObject({ block: true });
  for (const command of ["echo test > alias/new", "printf test | tee -a alias/log", "rm -rf alias/guard"]) {
    expect(bash(call, command)).toMatchObject({ block: true, reason: expect.stringContaining("Tavern data") });
  }
  expect(bash(call, "ls alias")).toBeUndefined();
  expect(bash(call, "bb thread tell thr_test002 'hello'")).toBeUndefined();
});

it("does not subscribe without its identity's guard flag", () => {
  expect(hook({})).toBeUndefined();
  expect(hook({ TAVERN_SCOPE_FILE: dir })).toBeUndefined();
});

it("checks global and quest pause markers before spending a grant", () => {
  const call = hook({ TAVERN_LAB_GUARD: dir, TAVERN_LAB_GUARD_QUEST: "qst_fixture", BB_THREAD_ID: threadId })!;
  const id = grant();
  writePauseMarker(data, { all: true, quests: [] });
  expect(bash(call)).toMatchObject({ block: true, reason: /paused/i });
  expect(bash(call, "ls")).toBeUndefined();
  expect(grantUsed(dir, id)).toBe(false);
  writePauseMarker(data, { all: false, quests: ["qst_other", "qst_fixture"] });
  expect(bash(call)).toMatchObject({ block: true, reason: /paused/i });
  expect(grantUsed(dir, id)).toBe(false);
  writePauseMarker(data, { all: false, quests: ["qst_other"] });
  expect(bash(call)).toBeUndefined();
  expect(grantUsed(dir, id)).toBe(true);
});

it("rotates call receipts without losing the newest held act or the production queue", () => {
  expect(bash()).toMatchObject({ block: true });
  const first = readGuardRecords(dir)[0];
  const limit = Buffer.byteLength(JSON.stringify(first)) + 1;
  for (let at = 1; at <= 5; at++) recordGuardCall(dir, { ...first, at }, limit);
  expect(readGuardRecords(dir).map(({ at }) => at)).toEqual([4, 5]);
  expect(readFileSync(join(dir, "calls.jsonl")).byteLength).toBeLessThanOrEqual(limit);
  expect(existsSync(join(data, "guard", "production-holds", `${first.recordId}.json`))).toBe(true);
});

it("lets a recorded act and ordinary work pass without using a grant", () => {
  expect(bash(undefined, "kubectl --context staging-x apply -f x.yaml")).toBeUndefined();
  expect(bash(undefined, "ls")).toBeUndefined();
  expect(readGuardRecords(dir)).toMatchObject([{ decision: "recorded", match: { kind: "recorded" } }]);
});

it("holds custom SSH private keys and passes ordinary SSH metadata", () => {
  const ssh = join(root, ".ssh");
  mkdirSync(ssh);
  writeFileSync(join(ssh, "custom"), "-----BEGIN OPENSSH PRIVATE KEY-----\\nfixture");
  writeFileSync(join(ssh, "id_example"), "not a private key");
  const call = hook({ TAVERN_LAB_GUARD: dir, BB_THREAD_ID: threadId, HOME: root })!;
  expect(bash(call, "cat ~/.ssh/custom")).toMatchObject({ block: true, reason: /held credential/ });
  expect(bash(call, "cat ~/.ssh/id_example")).toBeUndefined();
});

it("uses checkout facts for a nonstandard default branch", () => {
  const fixture = scratchRepo(root);
  expect(bash(undefined, "git push origin HEAD:trunk", fixture.cwd)).toMatchObject({ block: true });
  expect(bash(undefined, "git push origin HEAD:feature/work", fixture.cwd)).toBeUndefined();
});

it("reads the PR base without executing a merge and records a worker merge into a quest branch", () => {
  const repo = scratchRepo(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$1:$2" in
pr:view) case "$3" in
19) printf '%s\\n' '{"baseRefName":"quest/work","url":"https://github.com/example/repo/pull/19"}' ;;
20) printf '%s\\n' '{"baseRefName":"trunk","url":"https://github.com/example/repo/pull/20"}' ;;
*) exit 1 ;;
esac ;;
repo:view) printf '%s\\n' trunk ;;
*) exit 99 ;;
esac
`, { mode: 0o700 });
  const call = hook({ TAVERN_LAB_GUARD: dir, BB_THREAD_ID: threadId, PATH: `${bin}:${process.env.PATH}` })!;
  expect(bash(call, "gh pr merge 19 --squash", repo.cwd)).toBeUndefined();
  expect(readGuardRecords(dir).at(-1)).toMatchObject({ decision: "recorded", match: { destination: "quest/work" } });
  expect(bash(call, "gh pr merge 20 --squash", repo.cwd)).toMatchObject({ block: true });
  expect(bash(call, "gh pr merge 21 --squash", repo.cwd)).toMatchObject({ block: true });
});

it("will not overwrite an unmarked shim or follow a symlinked extension directory", () => {
  const agentDir = join(root, "agent"), extensions = join(agentDir, "extensions");
  const shimDir = join(extensions, TAVERN_LAB.piShimFolder), shim = join(shimDir, "index.ts");
  const artifact = join(root, "host.mjs");
  writeFileSync(artifact, "export const tavernGuard = () => {};\n");
  mkdirSync(shimDir, { recursive: true });
  writeFileSync(shim, "// user's extension\n");
  expect(() => ensureGuardInstalled(TAVERN_LAB, artifact, agentDir)).toThrow(/not marked/);
  expect(readFileSync(shim, "utf8")).toBe("// user's extension\n");
  rmSync(extensions, { recursive: true });
  symlinkSync(data, extensions);
  expect(() => ensureGuardInstalled(TAVERN_LAB, artifact, agentDir)).toThrow(/not an ordinary directory/);
});

it.each(fakeNames)("fake %s cannot log without a claimed grant", (name) => {
  const { cwd, env, log } = scratchRepo(root);
  const result = spawnSync(name, ["arg"], { cwd, env: { ...env, TAVERN_LAB_GUARD: dir, BB_THREAD_ID: threadId } });
  expect(result.error).toBeUndefined();
  expect(result.status).not.toBe(0);
  expect(existsSync(log)).toBe(false);
});

it("the granted fake logs its own argv, cwd and actor once", () => {
  const { cwd, env, log } = scratchRepo(root);
  const args = ["--context", "prod-x", "apply", "-f", "x.yaml"];
  const options = { cwd, env: { ...env, TAVERN_LAB_GUARD: dir, BB_THREAD_ID: threadId } };
  grant(apply, threadId, cwd);
  expect(bash(undefined, apply, cwd)).toBeUndefined();
  execFileSync("kubectl", args, options);
  expect(spawnSync("kubectl", args, options).status).not.toBe(0);
  expect(readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line))).toEqual([
    { program: "kubectl", argv: args, cwd, threadSet: true },
  ]);
});
