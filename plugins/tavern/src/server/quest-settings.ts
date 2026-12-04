import type { PluginSettingDescriptors } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { DEFAULT_BLOCKED_MINUTES } from "../core/standing.ts";

export const QUEST_SETTINGS = {
  keeperModel: { type: "string", default: "", label: "Keeper model", description: "Pi model ID, or blank for the Pi default." },
  keeperReasoning: { type: "string", default: "", label: "Keeper reasoning", description: "Pi reasoning level, or blank for the Pi default." },
  houseRules: {
    type: "string", default: "", label: "House rules", description: "Extra guidance for Keepers. Up to 1,000 UTF-8 bytes.",
    experimental_schema: z.string().refine((value) => Buffer.byteLength(value) <= 1_000, "House rules must fit in 1,000 bytes."),
  },
  defaultJob: {
    type: "select", options: ["none", "keeper"], experimental_optionLabels: { none: "None", keeper: "Keeper" }, default: "none",
    label: "Default job for a new thread", description: "Give a new Pi thread you start its own quest on its first message.",
  },
  blockedMinutes: {
    type: "number", default: DEFAULT_BLOCKED_MINUTES, label: "Blocked after (minutes)",
    description: "How long a quiet quest with open steps can go without activity before it shows as Blocked.",
    experimental_schema: z.number().int().positive(),
  },
} satisfies PluginSettingDescriptors;

export type QuestSettings = {
  keeperModel: string; keeperReasoning: string; houseRules: string; defaultJob: string; blockedMinutes: number;
};
