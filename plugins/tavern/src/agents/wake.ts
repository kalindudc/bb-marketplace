import type { QuestId } from "../core/ids.ts";
import type { PluginIdentity } from "../plugin-id.ts";

import { AGENT_BUDGET } from "./budget.ts";
import { withinBytes } from "../core/text.ts";

export const DEFAULT_WAKE_BYTES = AGENT_BUDGET.roles.questKeeper.wake;

export function wakeHeader(identity: PluginIdentity, questId: QuestId): string {
  const pointer = withinBytes(
    `Tavern quest ${questId}. Read ${identity.toolPrefix}ledger if this quest is not in context. The ledger has the current plan, decisions and open work. Use it before acting on the update.`,
    200,
  );
  return pointer;
}

export function wakeEventBytes(identity: PluginIdentity, questId: QuestId, limit: number): number {
  return limit - Buffer.byteLength(wakeHeader(identity, questId) + "\n\n");
}

export function formatWakePacket(
  identity: PluginIdentity, questId: QuestId, event: string, limit = Number(DEFAULT_WAKE_BYTES), standing?: string, metadata?: string,
): string {
  const pointer = wakeHeader(identity, questId);
  const budget = wakeEventBytes(identity, questId, limit) - (metadata ? Buffer.byteLength(metadata + "\n\n") : 0);
  const payload = event && withinBytes(event, budget);
  return [payload, pointer, metadata, standing].filter(Boolean).join("\n\n");
}
