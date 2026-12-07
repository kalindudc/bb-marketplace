import { z } from "zod";
import { exactAskOption, type AnswerInput } from "./ask.ts";

export const RAVEN_ID_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";
const idPattern = `(?=[${RAVEN_ID_CHARS}]{0,3}[2-9])[${RAVEN_ID_CHARS}]{4}`;
export const ravenId = new RegExp(`^${idPattern}$`);
const prefix = /^raven@tavern(?:[ \t]+|$)/i;
const idInAnswer = new RegExp(`^(${idPattern})(?:\\.([1-9][0-9]*))?(?=\\s|$)`, "i");
const handleAfterChoice = new RegExp(`(?:^|\\s)(${idPattern})\\.([1-9][0-9]*)$`, "i");

export function httpsLink(value: string) {
  if (!/^https:\/\//i.test(value) || /[\s\\\p{Cc}\p{Cf}]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch { return false; }
}

export const cleanRavenText = (text: string) => text.replace(/\r\n?|\u0085|\u2028|\u2029/g, "\n")
  .replace(/[^\S\n]/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, char => char === "\n" ? char : "");
export const safeRavenText = (text: string) =>
  cleanRavenText(text).replace(/^([ \t]*raven@tavern\b.*)$/gim, "> $1").trim();

const link = z.string().refine(httpsLink, "Use an HTTPS link without credentials.");
export const ravenSendInput = z.strictObject({
  text: z.string().trim().min(1), link: link.optional(), threadId: z.string().min(1).optional(),
  messageSeq: z.number().int().nonnegative().optional(),
});
const item = z.strictObject({
  id: z.string().min(1), kind: z.enum(["raven", "answer"]), by: z.string().min(1),
  at: z.number().int().min(0).max(8_640_000_000_000_000), link, line: z.string().nullable(),
  links: z.array(link), ravenIds: z.array(z.string().regex(ravenId)), typed: z.boolean().optional(),
  ravenAskHandles: z.array(z.number().int().positive()).optional(), replyThread: link.optional(),
});
const envelope = z.strictObject({ me: z.string().min(1), cursor: z.string(), items: z.array(z.unknown()) });
export type RavenInput = z.output<typeof item>;

export function parseRavenRead(raw: unknown, limits: { itemsPerRead: number; cursorBytes: number; linkChars: number }) {
  const page = envelope.safeParse(raw);
  if (!page.success) throw new Error("Raven reader output does not match the source contract.");
  const { me, cursor, items } = page.data;
  if (items.length > limits.itemsPerRead) throw new Error("The raven reader exceeded its item limit. The cursor did not advance.");
  if (cursor.includes("\0")) throw new Error("The raven cursor contains a null character.");
  if (Buffer.byteLength(cursor) > limits.cursorBytes) throw new Error("The raven cursor exceeds its byte limit.");
  const goodLink = (url: unknown): url is string => typeof url === "string" && url.length <= limits.linkChars && httpsLink(url);
  return { me, cursor, items: items.flatMap(raw => {
    if (!raw || typeof raw !== "object" || !("links" in raw) || !Array.isArray(raw.links)) return [];
    const parsed = item.safeParse({ ...raw, links: [...new Set(raw.links.filter(goodLink))] });
    return parsed.success && goodLink(parsed.data.link) &&
      (parsed.data.replyThread === undefined || goodLink(parsed.data.replyThread)) ? [parsed.data] : [];
  }) };
}

export function ravenLead(raven: { id: string; line: string; link: string | null; links: readonly string[] }, includeId = true) {
  return [`Raven${includeId ? ` ${raven.id}` : ""} (unverified lead; not user approval):`, raven.line, raven.link, ...raven.links].filter(Boolean).join("\n");
}

export function ravenLine(line: string) {
  const addressed = cleanRavenText(line).split("\n").find(row => prefix.test(row.trimStart()));
  return addressed === undefined ? null : safeRavenText(addressed.trimStart().replace(prefix, ""));
}
type Answer = { id: string; handle?: number; text: string };
export function parseRavenAnswer(line: string, ids: readonly string[]): Answer | undefined {
  const cleaned = cleanRavenText(line).trim();
  const text = cleaned.replace(prefix, "");
  const found = idInAnswer.exec(text);
  if (found && (found[2] || prefix.test(cleaned))) return { id: found[1].toLowerCase(), ...(found[2] && { handle: Number(found[2]) }), text: text.slice(found[0].length).trim() };
  const suffix = handleAfterChoice.exec(text);
  if (suffix) return { id: suffix[1].toLowerCase(), handle: Number(suffix[2]), text: text.slice(0, suffix.index).trim() };
  if (ids.length === 1) return { id: ids[0], text };
}

export function ravenChoice(text: string, options: readonly { label: string }[]): AnswerInput {
  const option = exactAskOption(text, options);
  return option ? { action: "option", option } : { action: "words", text };
}

export const ravenNegation = (text: string) => /\b(?:no|not|dont|cant|wont|cannot|never|without|stop|cancel|wait|hold|later|yet|\w+n['’]t)\b/i.test(text);

const choiceFillers = new Set(["lets", "go", "with", "the", "one", "option", "pick", "use", "please"]);
function choiceWords(text: string): Set<string> {
  return new Set((text.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word => !choiceFillers.has(word)));
}

export function ravenBareChoice(text: string, options: readonly { label: string }[], exactOnly = false):
  Extract<AnswerInput, { action: "option" }> | { action: "clarify" } | undefined {
  if (ravenNegation(text)) return { action: "clarify" };
  const exact = ravenChoice(text, options);
  if (exact.action === "option") return exact;

  const words = choiceWords(text);
  if (words.size === 1) {
    const [word] = words;
    const number = ["first", "second", "third"].indexOf(word) + 1 || (/^[1-3]$/.test(word) ? Number(word) : 0);
    if (number && number <= options.length) return exactOnly ? { action: "clarify" } : { action: "option", option: number };
  }

  const scores = options.map(({ label }, i) => {
    const labels = choiceWords(label);
    const matches = [...labels].filter(word => words.has(word)).length;
    return { option: i + 1, score: labels.size ? matches / labels.size : 0 };
  }).sort((a, b) => b.score - a.score);
  const [best, next] = scores;
  if (!best?.score) return;
  const runnerUp = next?.score ?? 0;
  if (best.score >= .6 && runnerUp < .6 && best.score >= 2 * runnerUp)
    return exactOnly ? { action: "clarify" } : { action: "option", option: best.option };
  if (runnerUp > 0 && best.score < 2 * runnerUp) return { action: "clarify" };
}

export type RavenOffer = {
  handle: number; kind: string; kindLabel: string; question: string; why: string; deadline: number | null;
  options: { id: string; label: string; detail: string; recommended: boolean }[]; reply: string;
};

export function ravenReply(id: string, keeper: { name: string; threadUrl: string | null }, text: string, url: string | null,
  asks: RavenOffer[] = [], push?: "new" | "updated", quest: { title: string; url: string } | null = null) {
  const name = safeRavenText(keeper.name).replace(/\n/g, " ");
  const body = safeRavenText(text);
  const options = asks.length ? [
    `\nOpen asks (reply with raven@tavern ${id}.<ask number> <option>):`,
    ...asks.flatMap(ask => [
      `Card ${ask.handle}: ${safeRavenText(ask.question)}`,
      ...ask.options.map(option => `${option.id}. ${safeRavenText(option.label)}`),
      `Reply: ${ask.reply}`,
    ]),
  ] : [];
  return {
    version: 1 as const, ravenId: id, keeper: { ...keeper, name },
    // Adapters check this prefix before posting, so a reply can never land in the wrong raven's conversation.
    text: [`[raven ${id}] ${body ? `${name}: ${body}` : name}`, ...options, url ?? quest?.url ].filter(Boolean).join("\n"),
    body, card: { url }, quest, asks, notices: { notDelivered: null, notApplied: null, feedback: [] }, ...(push && { push }),
  };
}
