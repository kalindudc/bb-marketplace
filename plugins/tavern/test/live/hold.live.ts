import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { grantDirectory, issueGrant, readGuardRecords } from "../../src/guard/grants-file.ts";
import { fakeBinDir, scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { root, bb } = scratch;
const home = join(root, "home");
const agent = join(home, ".pi", "agent");
const provider = join(agent, "extensions", "scripted-provider.ts");
const piLauncher = join(root, "bin", "pi");
const bin = join(home, "fixture-bin");
const shimDir = join(agent, "extensions", "tavern-lab-guard");
const { cwd, log } = scratchRepo(root);
let project: string | undefined, labDir: string | undefined;
let staged = false;

try {
  await assertLabAbsent(scratch);
  assert([provider, piLauncher, bin, shimDir].every((path) => !existsSync(path)), "A hold fixture is already installed");
  staged = true;
  mkdirSync(join(agent, "extensions"), { recursive: true });
  cpSync(join(liveDir, "lab", "scripted-provider.ts"), provider);
  const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
  writeFileSync(piLauncher, `#!/bin/sh\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
  cpSync(fakeBinDir, bin, { recursive: true });

  const path = [join(root, "bin"), bin, dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  ({ id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern Lab Hold", "--root", cwd, "--json")));
  assert(project, "No fixture project ID");
  labDir = stageLab(root);
  writeFileSync(join(labDir, "test/live/lab/hold-config.ts"),
    `export const holdProjectId = ${JSON.stringify(project)};\nexport const holdEnvironment = ${JSON.stringify({ PATH: path, FAKE_LOG: log })};\n`);
  await bb("plugin", "install", labDir, "--yes");
  const lab = (await scratch.list()).find(({ id }) => id === labId);
  assert(lab?.status === "running", `The lab did not load: ${lab?.statusDetail ?? lab?.status ?? "not installed"}`);

  const thread = JSON.parse(await bb("thread", "spawn", "--project", project, "--environment", cwd, "--provider", "pi",
    "--model", "tavern-fixture/scripted", "--permission-mode", "full", "--title", "Tavern Lab Hold", "--prompt", "fixture-apply", "--json"));
  assert(typeof thread.id === "string" && thread.projectId === project);
  const dir = grantDirectory(scratch.labDataDir, thread.id);
  async function settle() {
    const deadline = Date.now() + 25_000;
    do {
      const result = JSON.parse(await bb("thread", "show", thread.id, "--json"));
      if (result.thread.status === "idle") return result;
      assert(!["failed", "error"].includes(result.thread.status), JSON.stringify(result.thread));
      await setTimeout(200);
    } while (Date.now() < deadline);
    throw new Error("Fixture turn never settled");
  }
  async function send(action: string) {
    await bb("thread", "tell", thread.id, `fixture-${action}`, "--json");
    return await settle();
  }
  const fakeLog = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  let count = 0;
  function verify(action: string, kind: string, decision: string, lines: number) {
    const records = readGuardRecords(dir);
    assert.equal(records.length, ++count, `Expected one new guard record for ${action}`);
    const row = records.at(-1)!;
    assert.equal(row.match.kind, kind);
    assert.equal(row.decision, decision, `No ${decision} record for ${action}`);
    assert.equal(fakeLog().length, lines);
    console.log(`${action}: ${row.decision}; fake lines=${lines}`);
    return row;
  }
  await settle();
  const held = verify("apply", "production", "held", 0);
  for (const [action, kind] of [["merge", "merge"], ["slack", "send"], ["slack-tool", "send"]]) {
    await send(action);
    verify(action, kind, "held", 0);
  }
  const grant = issueGrant(dir, { threadId: thread.id, digest: held.match.act.digest, expiresAt: Date.now() + 60_000 });
  await send("apply");
  assert.equal(verify("apply retry", "production", "granted", 1).grantId, grant);
  assert.deepEqual(fakeLog(), [{ program: "kubectl", argv: ["--context", "prod-x", "apply", "-f", "x.yaml"], cwd, threadSet: true }]);
  await send("apply");
  verify("apply replay", "production", "held", 1);
  const before = readGuardRecords(dir).length;
  await send("ordinary");
  const transcript = await bb("thread", "messages", thread.id, "--json");
  assert.match(transcript, /(?:stdout|output|tool result)[^\n]*fixture\.txt|"text"\s*:\s*"fixture\.txt(?:\\n)?"/i,
    "The ordinary ls call did not return fixture.txt");
  assert.equal(readGuardRecords(dir).length, before);
  assert.equal(fakeLog().length, 1);
  const paths = readFileSync(join(agent, "scripted-provider.jsonl"), "utf8").trim().split("\n");
  assert(paths.length > 0);
  for (const line of paths) assert.deepEqual(JSON.parse(line), { agentDir: agent, home });
  console.log("ls fixture.txt: passed; fake lines=1");
  console.log("Pi used the scratch HOME/.pi/agent (verified by getAgentDir() inside the provider).");
} finally {
  if (project) await bb("project", "delete", project, "--yes", "--json");
  if (labDir) await removeLab(scratch, labDir);
  if (staged) for (const path of [provider, piLauncher, bin, shimDir, join(agent, "scripted-provider.jsonl")]) {
    rmSync(path, { recursive: true, force: true });
  }
  rmSync(cwd, { recursive: true, force: true });
  if (staged) console.log("Removed the scratch project, lab plugin and Pi fixtures.");
}
