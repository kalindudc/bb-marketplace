import { STANDINGS, type Standing } from "./standing.ts";

type Timed = { id: string; createdAt: number };
type QuestName = { quest: { questId: string; title: string } };
type QuestStanding = QuestName & Pick<Standing, "state" | "openAsks">;

export function compareAsks<T extends Timed & { questId: string }>(a: T, b: T) {
  return a.createdAt - b.createdAt || a.questId.localeCompare(b.questId) || a.id.localeCompare(b.id);
}

export function projectNeeds<A extends Timed & { questId: string }, S extends Timed, Q extends QuestStanding & { quest: { name: string } }>(
  asks: readonly A[], settings: readonly S[], standings: readonly Q[],
) {
  const sorted = [
    ...asks.map(item => ({ id: item.id, createdAt: item.createdAt, kind: "ask" as const, item, questId: item.questId })),
    ...settings.map(item => ({ id: item.id, createdAt: item.createdAt, kind: "settings" as const, item, questId: "" })),
  ].sort(compareAsks);
  const counts = new Map<string, number>();
  const quests = new Map(standings.map(row => [row.quest.questId, row.quest.name]));
  const hidden = new Map<string, { questId: string; name: string; first: string; count: number }>();
  const queue = [];
  for (const { kind, item, questId } of sorted) {
    const seen = counts.get(questId) ?? 0;
    if (kind === "settings") queue.push({ kind, item });
    else if (!questId || seen < 2) queue.push({ kind, item });
    else {
      const group = hidden.get(questId);
      if (group) group.count++;
      else hidden.set(questId, { questId, name: quests.get(questId) ?? "quest", first: item.id, count: 1 });
    }
    if (kind === "ask") counts.set(questId, seen + 1);
  }
  return {
    count: sorted.length, queue, more: [...hidden.values()],
    blocked: standings.filter(row => row.state === "Blocked" && row.openAsks === 0),
  };
}

export function compareStanding(a: QuestStanding, b: QuestStanding) {
  const rank = (state: Standing["state"]) => state === "Done" || state === "Dropped" ? STANDINGS.length : STANDINGS.indexOf(state);
  return rank(a.state) - rank(b.state) || a.quest.title.localeCompare(b.quest.title)
    || a.quest.questId.localeCompare(b.quest.questId);
}
