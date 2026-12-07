import { questName } from "./quest-name.ts";

export const QUEST_DRAFT_PROVIDER = "new-quest";
export const QUEST_DRAFT_LABEL = "Tavern";
export const HOME_ENTER_REFUSAL = "Enter doesn't send to the home Keeper. Use Send to the home Keeper in the preview, or remove the Tavern pill for a new thread.";
export type DraftChoice = { mode: "quest"; seed: number; name?: string } | { mode: "home" };

export function draftItem(choice: DraftChoice) {
  return choice.mode === "home" ? "home" : `quest:${choice.seed}:${choice.name ?? ""}`;
}

export function draftChoice(wireId: string): DraftChoice | undefined {
  if (wireId === `${QUEST_DRAFT_PROVIDER}:home`) return { mode: "home" };
  const match = /^new-quest:quest:(\d{1,10}):(.*)$/u.exec(wireId);
  if (!match) return;
  const seed = Number(match[1]);
  if (seed >= 2 ** 32) return;
  if (!match[2]) return { mode: "quest", seed };
  const name = questName.safeParse(match[2]);
  if (name.success) return { mode: "quest", seed, name: name.data };
}

export function draftGoal(text: string, pills: readonly { from: number; to: number }[]) {
  for (const { from, to } of [...pills].sort((a, b) => b.from - a.from))
    text = text.slice(0, from) + text.slice(to);
  return text.trim();
}

export function questStartRefusal(projectId: string | undefined | null, providerId: string | undefined, goal: string) {
  if (!projectId || projectId === "proj_personal") return { fix: "project", text: "Quests need a project. Pick one below." } as const;
  if (providerId !== "pi") return { fix: "pi", text: "Quests run on Pi. Switch to Pi to start this quest." } as const;
  if (!goal) return { fix: "goal", text: "Write the goal first. Its first line names the quest." } as const;
}
