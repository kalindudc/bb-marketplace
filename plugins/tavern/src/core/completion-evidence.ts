import { plainWords } from "./plain-words.ts";

type Check = { checker: string | null; family: string; sameFamily: boolean; commit: string; currentHead?: string };

export function checkedBy({ checker, family, sameFamily }: Check, start = "checked") {
  const name = checker && plainWords(checker) || "a Warden";
  const model = family !== "unknown" && plainWords(family) || "an unknown model family";
  return `${start} by ${name} on ${model}${sameFamily ? " (same model family as the maker)" : ""}`;
}

export function earlierCheck({ commit, currentHead }: Check, start = "met") {
  return currentHead ? `${start}, but checked an earlier commit (${commit.slice(0, 9)}), not the current head ${currentHead.slice(0, 9)}` : null;
}
