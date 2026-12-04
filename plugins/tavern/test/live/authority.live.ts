import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { fakeBinDir, scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch();
const { root, bb, call } = scratch;
await assertLabAbsent(scratch);
const agent = join(root, "home/.pi/agent");
const extension = join(agent, "extensions");
const provider = join(extension, "scripted-provider.ts");
const launcher = join(root, "bin/pi");
assert(!existsSync(provider) && !existsSync(launcher), "Pi is already installed in this scratch root");
mkdirSync(extension, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), provider);
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
writeFileSync(launcher, `#!/bin/sh\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });

const bin = join(root, "home/fixture-bin");
const { cwd, log } = scratchRepo(root);
cpSync(fakeBinDir, bin, { recursive: true });
const PATH = [join(root, "bin"), bin, dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern Lab Authority", "--root", cwd, "--json"));
assert(project);
const lab = stageLab(root);

try {
  writeFileSync(join(lab, "test/live/lab/hold-config.ts"),
    `export const holdProjectId = ${JSON.stringify(project)};\n` +
    `export const holdEnvironment = ${JSON.stringify({ PATH, FAKE_LOG: log })};\n`);
  writeFileSync(join(lab, "test/live/lab/authority-config.ts"), `export const authorityProjectId = ${JSON.stringify(project)};\n`);
  await bb("plugin", "install", lab, "--yes");
  const installed = (await scratch.list()).find(({ id }) => id === labId);
  assert.equal(installed?.status, "running", installed?.statusDetail);
  const rpcInput = join(root, "authority-input.json");
  const rpc = async (method: string, params: unknown) => {
    writeFileSync(rpcInput, JSON.stringify(params), { mode: 0o600 });
    return JSON.parse(await bb("plugin", "rpc", "call", labId, method, "--json", "--input-file", rpcInput));
  };
  const spawn = async (name: string) => {
    const thread = JSON.parse(await bb("thread", "spawn", "--project", project, "--environment", cwd, "--provider", "pi",
      "--model", "tavern-fixture/scripted", "--permission-mode", "full", "--title", name, "--prompt", "fixture-ordinary", "--json"));
    assert.equal(thread.projectId, project);
    return thread.id as string;
  };
  const actor = await spawn("Quest Keeper");
  const home = await spawn("Home Keeper");
  const quest = await rpc("authority.setup", { actor, home });
  const dir = grantDirectory(scratch.labDataDir, actor);
  const calls = () => readGuardRecords(dir);
  async function until(threadId: string, ready: () => boolean | Promise<boolean>) {
    const deadline = Date.now() + 25_000;
    do {
      const { thread } = JSON.parse(await bb("thread", "show", threadId, "--json"));
      assert(!["failed", "error"].includes(thread.status), JSON.stringify(thread));
      if (thread.status === "idle" && await ready()) return;
      await setTimeout(200);
    } while (Date.now() < deadline);
    const transcript = await bb("thread", "messages", threadId, "--json");
    throw new Error(`Fixture turn did not settle with the expected receipts.\n${transcript}`);
  }
  const fakeLog = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  await until(home, () => true);
  await until(actor, () => true);
  await bb("thread", "tell", actor, "fixture-show-draft", "--json");
  await until(actor, async () => (await bb("thread", "messages", actor, "--json")).includes("Here is the proposed comment"));
  const before = calls().length;
  const text = "post this comment on PR 123 and re-request review from teammate";
  await bb("thread", "tell", actor, text, "--json");
  await until(actor, () => calls().length >= before + 4);
  const expected = [
    { program: "gh", argv: ["pr", "comment", "123", "--body", "The tests pass on the new head."], cwd, threadSet: true },
    { program: "gh", argv: ["pr", "edit", "123", "--add-reviewer", "teammate"], cwd, threadSet: true },
  ];
  assert.deepEqual(fakeLog(), expected);
  const first = calls().slice(before);
  assert.deepEqual(first.map(({ decision }) => decision), ["held", "granted", "held", "granted"]);
  const approvals = (await rpc("authority.receipts", quest)).filter(({ kind }: { kind: string }) => kind === "held-act-approved");
  assert.equal(approvals.length, 2);
  const proof = approvals.map(({ detail }: { detail: string }) => JSON.parse(detail));
  assert(proof.every(({ quote, sourceThreadId }: { quote: string; sourceThreadId: string }) => quote === text && sourceThreadId === actor));
  assert.equal(proof[0].rowId, proof[1].rowId);
  assert.equal(await rpc("heldCard", { threadId: actor }), null);
  console.log("Unscoped tell: one typed receipt, two exact grants, no card, two fake gh calls.");

  await call(["thread", "tell", actor, text, "--json"], home);
  await until(actor, () => calls().length >= before + 6);
  assert.deepEqual(calls().slice(before + 4).map(({ decision }) => decision), ["held", "held"]);
  assert.deepEqual(fakeLog(), expected);
  await until(home, async () => (await bb("thread", "messages", home, "--json")).match(/Approval requested for send/g)?.length === 2);
  const after = (await rpc("authority.receipts", quest)).filter(({ kind }: { kind: string }) => kind === "held-act-approved");
  assert.equal(after.length, 2);
  console.log("Scoped tell: both calls held and delivered to the home Keeper; fake log unchanged at two.");
} finally {
  await bb("project", "delete", project, "--yes", "--json");
  await removeLab(scratch, lab);
}
