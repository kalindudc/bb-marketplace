export const RUN_ONCE = "Run it once";

export type CardAnswer = "approve" | "decline";

export function cardAnswer(text: string): CardAnswer | undefined {
  const word = text.trim().toLowerCase().replace(/[.!]$/, "");
  if (["yes", "approve", "run it"].includes(word)) return "approve";
  if (["no", "decline"].includes(word)) return "decline";
}
