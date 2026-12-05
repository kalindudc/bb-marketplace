import { existsSync, readFileSync } from "node:fs";
import type { QuestId } from "../core/ids.ts";
import { withinBytes } from "../core/text.ts";
import { formatWakePacket } from "../agents/wake.ts";
import type { PluginIdentity } from "../plugin-id.ts";

export function keeperInstructions(identity: PluginIdentity, entry: string, role: "keeper" | "home" | "outpost" = "keeper") {
  const directory = new URL("./src/agents/", entry);
  const root = existsSync(directory) ? directory : new URL("../src/agents/", entry);
  const base = [`${role}.md`, "safe-change.md"].map((file) => readFileSync(new URL(file, root), "utf8").trimEnd().replaceAll("{{tool}}", identity.toolPrefix));
  return (questId: QuestId, houseRules: string) => [
    formatWakePacket(identity, questId, "").trimEnd(),
    ...base,
    ...(houseRules.trim() ? ["House rules:\n" + withinBytes(houseRules, 1_000)] : []),
  ].join("\n\n");
}
