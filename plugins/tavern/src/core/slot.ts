import type { QuestId, ThreadId } from "./ids.ts";

export interface KeeperSlot {
  questId: QuestId;
  name: string;
  revision: number;
  threadId: ThreadId;
}

export function keeperTakeoverLine(name: string, previousName: string): string {
  return `${name} took over from ${previousName}`;
}

export type FenceEffect =
  | { kind: "fence-holder"; threadId: ThreadId }
  | { kind: "void-unused-grants"; issuerThreadId: ThreadId }
  | { kind: "route-deliveries-to-slot"; threadId: ThreadId; questId: QuestId };

export function advanceSlot(
  current: KeeperSlot,
  expectedRevision: number,
  newThreadId: ThreadId,
  name: string,
): { slot: KeeperSlot; effects: FenceEffect[] } {
  if (current.revision !== expectedRevision) throw new Error("Keeper slot revision changed");
  if (current.threadId === newThreadId) throw new Error("The replacement must be a different Keeper thread");

  return {
    slot: { ...current, name, revision: current.revision + 1, threadId: newThreadId },
    effects: [
      { kind: "fence-holder", threadId: current.threadId },
      { kind: "void-unused-grants", issuerThreadId: current.threadId },
      { kind: "route-deliveries-to-slot", threadId: current.threadId, questId: current.questId },
    ],
  };
}
