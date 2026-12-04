import { existsSync, readFileSync } from "node:fs";
import { JOBS, type WorkerJob } from "../core/jobs.ts";
import type { PluginIdentity } from "../plugin-id.ts";

export function workerInstructions(identity: PluginIdentity, entry: string) {
  const directory = new URL("./src/agents/", entry);
  const root = existsSync(directory) ? directory : new URL("../src/agents/", entry);
  const base = readFileSync(new URL("worker.md", root), "utf8").trimEnd()
    .replaceAll("tavern_", identity.toolPrefix);
  const texts = new Map(Object.entries(JOBS).map(([job, { instructions }]) => [
    job, base + "\n\n" + readFileSync(new URL(instructions, root), "utf8").trimEnd(),
  ]));
  return (job: WorkerJob) => texts.get(job)!;
}
