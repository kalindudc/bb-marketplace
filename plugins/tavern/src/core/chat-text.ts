import { plainWords } from "./plain-words.ts";

export type ChatReply = {
  acknowledgement?: string;
  outcome: string;
  next?: string;
};

export function formatChatText(raw: string, nameOf: (id: string) => string | undefined): string {
  const humanLinks = raw.replace(/https?:\/\/[^\s<>`]+/gi, url =>
    /\b(?:thr_|qst_)\w+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i.test(url) ? "the linked record" : url);
  return plainWords(humanLinks.replace(/\bask\s+(?=`?[\da-f]{8}-)/gi, ""), nameOf,
    id => id.startsWith("qst_") ? "a quest" : id.startsWith("thr_") ? "a thread" : "the earlier record");
}
