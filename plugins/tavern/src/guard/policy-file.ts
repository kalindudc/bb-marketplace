import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { GuardPolicy } from "../core/matcher.ts";
import { sendCommandsSchema, sendToolsSchema } from "../core/send-tools.ts";
import type { Settings } from "../core/settings.ts";
import { atomicWrite } from "./grants-file.ts";

const file = (dataDir: string) => join(dataDir, "forge-guard.json");
const envelope = z.strictObject({
  version: z.literal(1),
  profiles: z.array(z.object({ id: z.enum(["github", "gitlab"]), enabled: z.boolean() }).strict()
    .or(z.object({ program: z.string().min(1) }).passthrough())),
  sendCommands: sendCommandsSchema,
  sendTools: sendToolsSchema,
  pinnedPrograms: z.array(z.string().min(1)).default([]),
});

export const guardPolicyKeys = ["forgeProfiles", "sendCommands", "sendTools"] as const;
export const guardPolicy = (settings: Pick<Settings, typeof guardPolicyKeys[number]>): GuardPolicy => ({
  profiles: settings.forgeProfiles, sendCommands: settings.sendCommands, sendTools: settings.sendTools,
});

export function writeGuardPolicy(dataDir: string, settings: Pick<Settings, typeof guardPolicyKeys[number]>, pinnedPrograms: readonly string[] = []) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  atomicWrite(file(dataDir), JSON.stringify({ version: 1, ...guardPolicy(settings), pinnedPrograms }));
}

export function readGuardPolicy(dataDir: string) {
  return envelope.parse(JSON.parse(readFileSync(file(dataDir), "utf8")));
}
