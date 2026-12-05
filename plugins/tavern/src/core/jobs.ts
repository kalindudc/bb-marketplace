export const JOBS = {
  ranger: { label: "Ranger", model: "", reasoning: "", environment: "reuse", instructions: "ranger.md" },
  smith: { label: "Smith", model: "", reasoning: "", environment: "worktree", instructions: "smith.md" },
  warden: { label: "Warden", model: "", reasoning: "", environment: "worktree", instructions: "warden.md" },
  wanderer: { label: "Wanderer", model: "", reasoning: "", environment: "reuse", instructions: "wanderer.md" },
} as const;

export type WorkerJob = keyof typeof JOBS;
export const WORKER_JOBS = Object.keys(JOBS) as WorkerJob[];

export function modelFamily(model: string | undefined): string {
  return /^(claude|gpt|gemini)(?:-|$)/i.exec(model?.split("/").at(-1) ?? "")?.[1].toLowerCase() ?? "unknown";
}
