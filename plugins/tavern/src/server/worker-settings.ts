import type { PluginSettingDescriptors } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { JOBS, WORKER_JOBS, type WorkerJob } from "../core/jobs.ts";

type ModelKey = `${WorkerJob}Model` | `${WorkerJob}Reasoning`;
const models = Object.fromEntries(WORKER_JOBS.flatMap((job) => {
  const { label, model, reasoning } = JOBS[job];
  return [
    [`${job}Model`, { type: "string", default: model, label: `${label} model`,
      description: "Pi model ID, or blank for the Pi default." }],
    [`${job}Reasoning`, { type: "string", default: reasoning, label: `${label} reasoning`,
      description: "Pi reasoning level, or blank for the Pi default." }],
  ];
})) as Record<ModelKey, { type: "string"; default: string; label: string; description: string }>;

export const WORKER_SETTINGS = {
  ...models,
  workersPerQuest: {
    type: "number", default: 20, label: "Workers per quest",
    description: "How many workers a quest can have before the Keeper must release one.",
    experimental_schema: z.number().int().positive(),
  },
  workerLongMinutes: {
    type: "number", default: 60, label: "Worker running long (minutes)",
    description: "How long a worker can run before Tavern wakes the Keeper once for that turn.",
    experimental_schema: z.number().positive(),
  },
} satisfies PluginSettingDescriptors;

export type WorkerSettings = Record<ModelKey, string> & { workersPerQuest: number; workerLongMinutes: number };
