import type { AskView } from "./ask.ts";
import { compareAsks, compareStanding } from "./needs.ts";
import type { NeedsView } from "./surfaces-rpc.ts";

export const HOMEPAGE_QUESTS = 5;

export function homepageQuests({ standings, queue }: Pick<NeedsView, "standings" | "queue">) {
  const oldest = new Map<string, AskView>();
  for (const { kind, item } of queue) {
    if (kind !== "ask") continue;
    const first = oldest.get(item.questId);
    if (!first || compareAsks(item, first) < 0) oldest.set(item.questId, item);
  }
  const active = standings.filter(row => row.quest.kind !== "home" && !row.closed && row.state !== "Keeper archived")
    .map(row => ({ ...row, ask: oldest.get(row.quest.questId) }));
  active.sort((a, b) => a.state === "Needs you" && b.state === "Needs you"
    ? (a.ask?.createdAt ?? a.oldestAt ?? Infinity) - (b.ask?.createdAt ?? b.oldestAt ?? Infinity) || compareStanding(a, b)
    : compareStanding(a, b));
  return { total: active.length, rows: active.slice(0, HOMEPAGE_QUESTS) };
}
