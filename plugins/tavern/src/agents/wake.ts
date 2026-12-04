import type { QuestId } from "../core/ids.ts";
import type { PluginIdentity } from "../plugin-id.ts";

import { withinBytes } from "../core/text.ts";

export function formatWakePacket(identity: PluginIdentity, questId: QuestId, event: string): string {
  const pointer = withinBytes(
    `Tavern quest ${questId}. Read ${identity.toolPrefix}ledger if this quest is not in context. The ledger has the current plan, decisions and open work. Use it before acting on the update.`,
    200,
  );
  const header = pointer + "\n\n";
  return header + withinBytes(event, 2_000 - Buffer.byteLength(header));
}
