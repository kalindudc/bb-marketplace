import { z } from "zod";
import { rollbackDetails } from "./work.ts";
import { HELD_KINDS } from "./held-acts.ts";
import { type PlanChange } from "./plan.ts";
import { usd } from "./spend.ts";
import { autoClose, closeClaims } from "./work.ts";

export const DEFAULT_ASK_TEXT_BYTES = 4_000;
export const RUN_ONCE = "Run it once";
export const OWN_WORDS = "In my own words";
export const ASK_DIRECTIVE = "tavern-ask";
export const askId = z.uuid();
export const askVersion = z.number().int().positive();
const text = z.string().trim().min(1);
const option = z.object({ label: text, detail: text });
const pick = z.number().int().min(1).max(3);
export const draftFields = {
  question: text, why: text, options: z.array(option).min(1).max(3), recommendation: pick,
  meanwhile: text, defaultAt: z.number().int().positive().optional(),
};
export const askDraft = z.strictObject(draftFields)
  .refine(({ options, recommendation }) => recommendation <= options.length, "Recommend one of the listed options.");
export type AskDraft = z.output<typeof askDraft>;
export const askEffect = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("raise-cap"), usd: usd.positive() }),
  z.strictObject({ kind: z.literal("open-outpost"), projectId: text, charter: text }),
  z.strictObject({ kind: z.literal("outpost-charter"), revision: z.int(), basedOn: z.int(), charter: text }),
  z.strictObject({ kind: z.literal("replace-keeper"), questId: text.regex(/^qst_.+$/), reason: text, revision: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("quest-close"), revision: z.int(), plan: z.int(), claims: closeClaims, dropped: z.boolean() }),
  z.strictObject({ kind: z.literal("home-quest-close"), dropped: z.boolean(), targets: z.array(z.strictObject({
    questId: text.regex(/^qst_.+$/), revision: z.int(), plan: z.int(), claims: closeClaims,
  })).min(1) }),
  z.strictObject({ kind: z.literal("auto-close"), revision: z.int(), condition: autoClose.nullable(), before: autoClose.nullable(),
    doneWhen: z.array(z.strictObject({ id: text, text })).optional() }),
  z.strictObject({ kind: z.literal("auto-close-criteria"), revision: z.int(), condition: autoClose,
    change: z.strictObject({ basedOn: z.int().nonnegative(), section: z.literal("doneWhen"), id: text,
      text: z.string().optional(), remove: z.boolean().optional() }) satisfies z.ZodType<PlanChange> }),
]);
export type AskEffect = z.output<typeof askEffect>;

export const answerInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("option"), option: pick, note: text.optional() }),
  z.strictObject({ action: z.literal("words"), text }),
  z.strictObject({ action: z.enum(["approve", "decline"]), note: text.optional() }),
]);
export type AnswerInput = z.output<typeof answerInput>;
export const receipt = z.object({
  by: z.enum(["user", "default"]), surface: z.enum(["card", "thread", "timer", "slack"]), at: z.number(),
  text: z.string(), option: pick.optional(), note: z.string().optional(),
});
export type Receipt = z.output<typeof receipt>;
export const keeperReview = z.strictObject({ change: text, why: text, undo: text });
export type KeeperReview = z.output<typeof keeperReview>;
export const productionCard = z.object({
  scope: z.union([z.object({ context: z.string().nullable(), namespace: z.string().nullable(), override: z.string().optional() }),
    z.object({ workspace: z.string().nullable(), directory: z.string() })]).optional(),
  minutes: z.number(),
});
export const exactCard = z.object({
  kind: z.enum(HELD_KINDS), target: z.string(), command: z.string(), cwd: z.string(), summary: z.string().optional(),
  actor: z.string(), check: z.string().nullable(), canReply: z.boolean(),
  state: z.enum(["waiting", "approved", "declined", "escalated", "used", "expired"]),
  expiresAt: z.number().nullable(), rollback: rollbackDetails.optional(),
  production: productionCard.optional(), review: keeperReview.optional(),
  refusal: z.object({ reason: z.string(), receiptKey: z.string() }).optional(),
  headCheck: z.discriminatedUnion("state", [
    z.object({ state: z.literal("checked"), sha: z.string() }),
    z.object({ state: z.enum(["unchecked", "changed", "unavailable"]) }),
  ]).optional(),
});
export const askView = z.object({
  id: askId, questId: z.string(), threadId: z.string(), asker: z.string(), createdAt: z.number(),
  question: z.string(), why: z.string(), meanwhile: z.string(), options: z.array(option),
  recommendation: pick.nullable(), custom: z.literal(OWN_WORDS), defaultAt: z.number().nullable(),
  version: askVersion, status: z.enum(["open", "answered", "withdrawn", "expired"]),
  withdrawnReason: z.string().nullable(), replacedBy: askId.nullable(), answer: receipt.nullable(),
  exact: exactCard.nullable(), hasEffect: z.boolean().optional(), effectFailure: z.string().nullable().optional(),
});
export type AskView = z.output<typeof askView>;

export class AskRefusal extends Error {}

export function exactAskOption(text: string, options: readonly { label: string }[]) {
  const value = text.trim().toLowerCase();
  if (/^[1-3]$/.test(value) && Number(value) <= options.length) return Number(value);
  const matches = options.flatMap(({ label }, i) => value === label.toLowerCase() ? [i + 1] : []);
  return matches.length === 1 ? matches[0] : undefined;
}

export function plainReceipt(
  ask: Pick<AskView, "options"> & { effect?: AskEffect | null }, input: AnswerInput, surface: Receipt["surface"], at: number,
): Receipt {
  if (ask.effect && input.action === "words") {
    const option = exactAskOption(input.text, ask.options);
    if (!option) throw new AskRefusal("Reply with the exact option label or number.");
    input = { action: "option", option };
  }
  const author = { by: surface === "timer" ? "default" as const : "user" as const, surface, at };
  if (input.action === "words") return { ...author, text: input.text };
  if (input.action === "option") {
    const option = ask.options[input.option - 1];
    if (option) return { ...author, option: input.option, text: option.label, ...(input.note && { note: input.note }) };
  }
  throw new AskRefusal("Choose an option on this ask or answer in your own words.");
}

export function threadAnswer(text: string) {
  const match = /^answer ([0-9a-f-]+) v([1-9][0-9]*)(?: option ([123]))?:\s*([\s\S]*)$/i.exec(text.trim());
  if (!match || !askId.safeParse(match[1]).success || !askVersion.safeParse(Number(match[2])).success) return;
  const value = match[4].trim();
  const input: AnswerInput = match[3]
    ? { action: "option", option: Number(match[3]), ...(value && { note: value }) }
    : { action: "words", text: value };
  return { id: match[1].toLowerCase(), version: Number(match[2]), input };
}
