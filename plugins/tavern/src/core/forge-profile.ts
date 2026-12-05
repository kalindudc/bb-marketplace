import { z } from "zod";

export const writeCapabilities = ["reply", "resolve", "rereview", "merge", "queue"] as const;
export type WriteCapability = typeof writeCapabilities[number];

const program = z.string().regex(/^[\w][\w.+-]*$/);
export const argvPrefix = z.string().regex(/^[\w./-]+(?: [\w./-]+)*$/);
export const cliFlag = z.string().regex(/^--?[\w-]+$/);
const prefixes = z.array(argvPrefix).optional();
const flags = z.array(cliFlag).optional();
const texts = z.array(z.string().min(1)).optional();
export const recipeSlot = /\{(change|thread|comment|reviewer|body)\}/g;
const recipePrefix = (value: string) => value.split(" ").slice(0, value.split(" ").findIndex(word => word.includes("{"))).join(" ");
const recipeTemplate = z.string().refine(value => {
  const words = value.split(" ");
  return /^[\w]/.test(words[0]) && recipePrefix(value) !== "" && value.includes("{change}") && words.every(word =>
    /^[\w./-]+$/.test(word) || /^(?:--[\w-]+=)?\{(?:change|thread|comment|reviewer|body)\}$/.test(word));
}, "Use a literal command prefix and argv slots, including {change}; no shell syntax.");
const scriptPath = z.string().regex(/^\/[^\r\n\0]+$/).optional();

const commandForge = z.strictObject({
  id: program, kind: z.literal("command"), program, enabled: z.boolean().optional(),
  like: z.literal("github").optional(), remotes: texts,
  sends: prefixes, merges: prefixes, drafts: prefixes, tokens: prefixes, comments: prefixes,
  draftToSend: flags, mergeComments: texts, repositoryFlags: flags, bodyFlags: flags, changeNouns: texts,
  refPath: z.string().regex(/^\/(?:[\w.-]+\/)+$/).optional(),
  open: scriptPath, state: scriptPath, events: scriptPath, deploys: scriptPath,
  recipes: z.partialRecord(z.enum(writeCapabilities), recipeTemplate).optional(),
}).refine(p => !["github", "gitlab"].includes(p.id) && !["gh", "glab"].includes(p.program), "Use a distinct id and CLI for a command adapter.")
  .refine(p => [p.sends, p.merges, p.drafts, p.tokens, Object.keys(p.recipes ?? {})].some(items => items?.length), "Declare at least one held or recorded argv prefix.")
  .refine(p => {
    const send = [...(p.sends ?? []), ...recipePrefixes(p, "reply", "resolve", "rereview")];
    const merge = [...(p.merges ?? []), ...recipePrefixes(p, "merge", "queue")];
    const overlaps = (a: string, b: string) => a === b || a.startsWith(b + " ") || b.startsWith(a + " ");
    return recipePrefixes(p, "reply", "resolve", "rereview").every(a => ![...merge, ...(p.tokens ?? [])].some(b => overlaps(a, b))) &&
      recipePrefixes(p, "merge", "queue").every(a => ![...send, ...(p.tokens ?? [])].some(b => overlaps(a, b)));
  }, "A write recipe cannot overlap a held prefix of another kind.");
export type CommandForge = z.output<typeof commandForge>;
export function recipePrefixes(profile: { recipes?: Partial<Record<WriteCapability, string>> }, ...kinds: WriteCapability[]) {
  return kinds.flatMap(kind => profile.recipes?.[kind] ? [recipePrefix(profile.recipes[kind])] : []);
}
const builtinProfile = z.strictObject({ id: z.enum(["github", "gitlab"]), enabled: z.boolean() });
export const profilesSchema = z.union([commandForge, builtinProfile]);
export const forgeProfiles = z.array(profilesSchema).refine(profiles =>
  new Set(profiles.map(p => p.id)).size === profiles.length &&
  new Set(profiles.flatMap(p => "program" in p ? [p.program] : [])).size === profiles.filter(p => "program" in p).length,
  "Forge ids and command adapter programs must be unique.");

export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
