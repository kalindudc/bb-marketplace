import { createHash } from "node:crypto";
import type { Ask } from "../../shared/schema";
import { isNoticeEffect, needsKeeperReview } from "../ask-effects";

export type RavenAskOffer = { askId: string; version: string; handle: number; sentAt: number };
export type RavenAskOffers = { source: string; nextHandle: number; entries: RavenAskOffer[] };

export function ravenAskVersion(ask: Ask) {
  const { id, keeperThreadId, boardQuestId, question, why, kind, options, proceedAt, effect, target, draft, change, undo, runThreadId, scopeChange, releaseHoldId, lane } = ask;
  return createHash("sha256").update(JSON.stringify({ id, keeperThreadId, boardQuestId, question, why, kind, options,
    proceedAt, effect, target, draft, change, undo, runThreadId, scopeChange, releaseHoldId, lane })).digest("hex");
}

export function canOfferRavenAsk(ask: Ask) {
  return ask.state === "open" && ask.lane !== "keeper" && ask.lane !== "tavern" && !!ask.effect && !isNoticeEffect(ask.effect) && !needsKeeperReview(ask.effect);
}

export function assertRavenAskCurrent(ask: Ask, version: string, at: number, now: number) {
  if (!canOfferRavenAsk(ask) || ravenAskVersion(ask) !== version) throw new Error("That ask has closed or changed. Use a fresh reply or open the Tavern card.");
  if (at < ask.createdAt || ask.proceedAt !== null && (now >= ask.proceedAt || at >= ask.proceedAt))
    throw new Error("That ask’s answer window has closed. Open the Tavern card.");
}

function optionWords(text: string) { return text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase(); }
export function ravenOption(ask: Ask, line: string) {
  const words = optionWords(line);
  const outcome = ["approve", "approved", "yes", "ok"].includes(words) ? "approve" : ["decline", "declined", "no", "deny"].includes(words) ? "decline" : null;
  const explicit = ask.options.filter(o => optionWords(o.id) === words || optionWords(o.label) === words);
  if (explicit.length) return explicit.length === 1 ? explicit[0] : undefined;
  if (!outcome) return;
  const outcomes = ask.effect?.type === "decision" ? ask.effect.outcomes : undefined;
  const matches = ask.options.filter(o => o.id === (outcome === "approve" ? "approve" : "deny") ||
    outcomes?.some(a => a.optionId === o.id && a.outcome === outcome));
  return matches.length === 1 ? matches[0] : undefined;
}

export function describeRavenAsk(ravenId: string, ask: Ask, handle: number) {
  const details = { why: ask.why, target: ask.target, commandThread: ask.runThreadId, change: ask.change, undo: ask.undo, draft: ask.draft ?? undefined,
    scopeChange: ask.scopeChange };
  const kind = ask.kind[0]!.toUpperCase() + ask.kind.slice(1).replaceAll("-", " ");
  const deadline = ask.proceedAt === null ? [] : [`Answer before ${new Date(ask.proceedAt).toLocaleString("en", { dateStyle: "medium", timeStyle: "long" })}.`];
  return [`${ravenId}.${handle} ${kind}: ${ask.question}`, ...deadline, JSON.stringify(details),
    ...ask.options.map(option => `  ${option.id}: ${option.label}${option.detail ? ` — ${option.detail}` : ""}`)].join("\n");
}
