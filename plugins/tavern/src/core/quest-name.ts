import { z } from "zod";

const word = String.raw`[\p{L}\p{N}][\p{L}\p{N}\p{M}]*`;
const plainWords = new RegExp(`^${word}(?: ${word})*$`, "u");
export const questName = z.string().trim().refine(
  name => [...name].length <= 32 && plainWords.test(name),
  "Use plain words (at most 32 characters) for the quest name.",
);

export function deriveQuestName(title: string): string {
  const limit = 28;
  const words = title.match(new RegExp(word, "gu")) ?? [];
  let name = "";
  for (const word of words) {
    const next = name ? `${name} ${word}` : word;
    const characters = [...next];
    if (characters.length > limit) return name || characters.slice(0, limit).join("");
    name = next;
  }
  return name || "Quest";
}

export function questSlug(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32).replace(/^-|-$/g, "") || "quest";
}
