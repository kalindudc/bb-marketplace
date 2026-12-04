import type { QuestId } from "../core/ids.ts";
import type { PluginIdentity } from "../plugin-id.ts";

function withinBytes(text: string, limit: number): string {
  if (Buffer.byteLength(text) <= limit) return text;
  const suffix = "…";
  const parts: string[] = [];
  let remaining = limit - Buffer.byteLength(suffix);
  for (const point of text) {
    remaining -= Buffer.byteLength(point);
    if (remaining < 0) break;
    parts.push(point);
  }
  return parts.join("") + suffix;
}

export function formatWakePacket(identity: PluginIdentity, questId: QuestId, event: string): string {
  const pointer = withinBytes(
    `Tavern quest ${questId}. Read ${identity.toolPrefix}ledger if this quest is not in context. The ledger has the current plan, decisions and open work. Use it before acting on the update.`,
    200,
  );
  const header = pointer + "\n\n";
  return header + withinBytes(event, 2_000 - Buffer.byteLength(header));
}
