export const JOBS = {
  ranger: { label: "Ranger", model: "anthropic/claude-sonnet-5-5", reasoning: "high", environment: "reuse", instructions: "ranger.md" },
  smith: { label: "Smith", model: "openai/gpt-6.1-sol", reasoning: "xhigh", environment: "worktree", instructions: "smith.md" },
  warden: { label: "Warden", model: "anthropic/claude-sonnet-5-5", reasoning: "high", environment: "worktree", instructions: "warden.md" },
  wanderer: { label: "Wanderer", model: "", reasoning: "", environment: "reuse", instructions: "wanderer.md" },
} as const;

export type WorkerJob = keyof typeof JOBS;
export const WORKER_JOBS = Object.keys(JOBS) as WorkerJob[];

export function modelFamily(model: string | undefined): string {
  return /^(claude|gpt|gemini)(?:-|$)/i.exec(model?.split("/").at(-1) ?? "")?.[1].toLowerCase() ?? "unknown";
}
