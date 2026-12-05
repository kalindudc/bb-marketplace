import { z } from "zod";

const oldWord = String.raw`[\p{L}\p{N}][\p{L}\p{N}\p{M}]*`;
const word = String.raw`${oldWord}(?:['’]${oldWord})*`;
const plainWords = new RegExp(`^${word}(?: ${word})*$`, "u");
export const questName = z.string().trim().refine(
  name => [...name].length <= 32 && plainWords.test(name),
  "Use plain words (at most 32 characters) for the quest name.",
);

// The shipped name migration must continue to derive exactly the old names.
export function legacyQuestName(title: string): string {
  return nameFrom(title, oldWord);
}

export function deriveQuestName(title: string): string {
  const line = title.trimStart().split("\n", 1)[0].replace(/(?:^\s*|\s+)\[(?:fixture|test|scratch)\b[^\]\n]*\]\s*/gi, " ").trim();
  return nameFrom(line, word);
}

function nameFrom(title: string, pattern: string): string {
  const limit = 28;
  const words = title.match(new RegExp(pattern, "gu")) ?? [];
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
