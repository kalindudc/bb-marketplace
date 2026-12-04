import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import type { DispatchRow } from "../../src/server/provenance.ts";
import { assertLabAbsent, installedTavern, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const [scenario, phase, ...args] = process.argv.slice(2);
assert(scenario === "provenance" && ["prepare", "collect", "cleanup"].includes(phase) && args.length === 0,
  "Usage: npm run test:live -- provenance prepare|collect|cleanup");
const scratch = await requireScratch();
const { bb, root, url } = scratch;
const statePath = join(root, "provenance-state.json");
const marker = "probe-5";
type Run = {
  repo: string;
  projectId: string;
  labDir?: string;
  threadId?: string;
  whoami?: unknown;
  scopedWhoami?: unknown;
  tavernBefore: ReturnType<typeof installedTavern>;
};
type Observation = { context: MessageDispatchHookContext; classified: DispatchRow[] };

async function rpc(method: string, input?: Record<string, string>) {
  const inputPath = join(root, "provenance-rpc-input.json");
  try {
    if (input) writeFileSync(inputPath, JSON.stringify(input));
    return JSON.parse(await bb("plugin", "rpc", "call", labId, method, "--json",
      ...(input ? ["--input-file", inputPath] : [])));
  } finally {
    if (input) rmSync(inputPath, { force: true });
  }
}

async function cleanup(run: Run) {
  // Delete held messages before unloading the hook that kept them away from providers.
  await bb("project", "delete", run.projectId, "--yes", "--json");
  if (run.labDir) await removeLab(scratch, run.labDir);
  assert.deepEqual(installedTavern(await scratch.list()), run.tavernBefore);
  rmSync(run.repo, { force: true, recursive: true });
  rmSync(statePath, { force: true });
  console.log("Removed the scratch project, held messages and local-path lab.");
}

if (phase === "prepare") {
  await assertLabAbsent(scratch);
  assert(!existsSync(statePath), "A provenance run is already in progress");
  const tavernBefore = installedTavern(await scratch.list());
  const repo = mkdtempSync(join(root, "provenance-repo-"));
  let run: Run | undefined;
  try {
    execFileSync("git", ["init", "-q", repo], { env: { PATH: process.env.PATH, HOME: join(root, "home") } });
    const project = JSON.parse(await bb("project", "create", "--name", "Tavern Lab Provenance", "--root", repo, "--json"));
    assert(typeof project.id === "string", "No scratch project ID");
    run = { repo, projectId: project.id, tavernBefore };
    run.labDir = stageLab(root, run.projectId);
    await bb("plugin", "install", run.labDir, "--yes");
    assert.deepEqual(installedTavern(await scratch.list()), tavernBefore);
    const lab = (await scratch.list()).find(({ id }) => id === labId);
    assert(lab?.enabled && lab.status === "running", `The lab did not load: ${lab?.statusDetail ?? lab?.status ?? "not installed"}`);
    run.whoami = await rpc("lab.whoami");

    const thread = JSON.parse(await bb("thread", "spawn", "--project", run.projectId, "--environment", repo,
      "--provider", "pi", "--model", "openai/gpt-5-mini", "--permission-mode", "full",
      "--title", "Tavern Lab Provenance", "--prompt", "probe-1", "--json"));
    assert(typeof thread.id === "string" && thread.projectId === run.projectId, "No owned scratch thread ID");
    run.threadId = thread.id;
    const observations: string[] = await rpc("lab.observations");
    assert(observations.some((row) => row.includes("probe-1")), "The hold hook did not see the first message");
    const cli = JSON.parse(await bb("thread", "tell", thread.id, "probe-2", "--mode", "queue", "--json"));
    assert.equal(cli.delivery, "queued");
    await rpc("lab.send", { threadId: thread.id, text: "probe-3" });
    const sender = JSON.parse(await bb("thread", "spawn", "--project", run.projectId, "--environment", repo,
      "--provider", "pi", "--model", "openai/gpt-5-mini", "--permission-mode", "full",
      "--title", "Tavern Lab Probe Sender", "--prompt", "probe-sender", "--json"));
    assert(typeof sender.id === "string" && sender.projectId === run.projectId, "No owned scratch sender ID");
    const scoped = JSON.parse(await scratch.call(
      ["thread", "tell", thread.id, "probe-4", "--mode", "queue", "--json"], sender.id,
    ));
    assert.equal(scoped.queuedMessage.senderThreadId, sender.id);
    assert.equal(scoped.queuedMessage.initiator, "agent");
    run.scopedWhoami = JSON.parse(await scratch.call(["plugin", "rpc", "call", labId, "lab.whoami", "--json"], sender.id));
    writeFileSync(statePath, JSON.stringify(run), { mode: 0o600 });
    console.log(`WAITING: Kalindu, open ${url} and type ${marker} in thread ${thread.id}`);
  } catch (error) {
    if (run) await cleanup(run);
    else rmSync(repo, { force: true, recursive: true });
    throw error;
  }
} else {
  const run: Run = JSON.parse(readFileSync(statePath, "utf8"));
  assert(run.repo.startsWith(join(root, "provenance-repo-")) &&
    run.labDir?.startsWith(join(root, "stage-")), "Invalid scratch ownership record");
  if (phase === "cleanup") {
    await cleanup(run);
  } else {
    const observations: Observation[] = (await rpc("lab.observations") as string[]).map((row) => JSON.parse(row));
    if (!observations.some(({ context }) => context.input.text.includes(marker))) {
      throw new Error(`No ${marker} dispatch observed yet; keep the scratch session for collect or cleanup`);
    }
    try {
      const receipt = JSON.parse(await bb("thread", "show", run.threadId!, "--json"));
      assert.equal(receipt.thread.status, "pending", "The probe must never launch a provider turn");
      const queue = JSON.parse(await bb("thread", "queue", "list", run.threadId!, "--json"));
      writeFileSync(join(root, "provenance-evidence.json"), JSON.stringify({
        observations, queue, whoami: run.whoami, scopedWhoami: run.scopedWhoami, status: receipt.thread.status,
      }, null, 2), { mode: 0o600 });
    } finally {
      await cleanup(run);
    }
  }
}
