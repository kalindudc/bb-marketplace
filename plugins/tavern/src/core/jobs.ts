export const JOBS = {
  ranger: { label: "Ranger", model: "", reasoning: "", environment: "reuse", instructions: "ranger.md" },
  smith: { label: "Smith", model: "", reasoning: "", environment: "worktree", instructions: "smith.md" },
  warden: { label: "Warden", model: "", reasoning: "", environment: "worktree", instructions: "warden.md" },
  wanderer: { label: "Wanderer", model: "", reasoning: "", environment: "reuse", instructions: "wanderer.md" },
} as const;

export type WorkerJob = keyof typeof JOBS;
export const WORKER_JOBS = Object.keys(JOBS) as WorkerJob[];

/** The job word to show after a worker's name, or null when the name already says it ("Scaling Overrides Warden"). */
export function jobAfterName(name: string, job: WorkerJob): string | null {
  const label = JOBS[job].label;
  return new RegExp(`\\b${label}\\b`, "i").test(name) ? null : label;
}

export function modelFamily(model: string | undefined): string {
  return /^(claude|gpt|gemini)(?:-|$)/i.exec(model?.split("/").at(-1) ?? "")?.[1].toLowerCase() ?? "unknown";
}
