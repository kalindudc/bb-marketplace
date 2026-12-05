import { z } from "zod";
import { flagsMatch, option, positionals } from "./argv.ts";
import { githubBase, githubDefault, githubMerge, githubRefs, githubSend, githubShape, githubState } from "./forge-github.ts";
import { gitlab } from "./forge-gitlab.ts";

export type ForgeEffect = { kind: "send" | "merge" | "draft" | "credential"; target: string; destination?: string;
  selector?: string; repository?: string; forceHold?: boolean };
export type ForgeShape = { name: "comment" | "review" | "ready" | "review-request" | "merge"; body?: string; reviewers?: readonly string[] };
export type ForgeRefs = { path: string; separator: string; nouns: readonly string[]; defaultHost?: string };
export type ForgeLookup = { cwd: string; repository?: string; selector: string };
export type ForgeState = { state: "draft" | "open" | "merged" | "closed"; head?: string };
export type RunForge = (program: string, cwd: string, args: readonly string[]) => string | undefined;
export type RunForgeAsync = (program: string, cwd: string, args: readonly string[]) => Promise<string | undefined>;
export type DraftRequest = { cwd: string; remote: string; base: string; head: string; title: string; body: string };

export interface ForgeAdapter {
  id: string;
  kind: "github" | "gitlab" | "command";
  program: string;
  enabled: boolean;
  refs: ForgeRefs;
  credentialFiles?: readonly string[];
  profile?: CommandForge;
  invalid?: true;
  classify(args: readonly string[]): ForgeEffect | undefined;
  consentShape(args: readonly string[]): ForgeShape | undefined;
  prBase?(run: RunForge, query: ForgeLookup): { base: string; defaultBranch?: string } | undefined;
  defaultBranch?(run: RunForge, cwd: string, repository: string): string | undefined;
  state?(run: RunForgeAsync, query: ForgeLookup): Promise<ForgeState | undefined>;
  openDraft?(run: RunForgeAsync, query: DraftRequest): Promise<string | undefined>;
  probe(run: RunForge, cwd: string): ForgeProbe;
}

type ForgeProbe = { installed: boolean; version?: string; hosts: { host: string; authed: boolean | "unknown" }[] };

const program = z.string().regex(/^[\w][\w.+-]*$/);
export const argvPrefix = z.string().regex(/^[\w./-]+(?: [\w./-]+)*$/);
export const cliFlag = z.string().regex(/^--?[\w-]+$/);
const prefixes = z.array(argvPrefix).optional();
const flags = z.array(cliFlag).optional();
const texts = z.array(z.string().min(1)).optional();

const commandForge = z.strictObject({
  id: program, kind: z.literal("command"), program, enabled: z.boolean().optional(),
  like: z.literal("github").optional(), remotes: texts,
  sends: prefixes, merges: prefixes, drafts: prefixes, tokens: prefixes, comments: prefixes,
  draftToSend: flags, mergeComments: texts, repositoryFlags: flags, bodyFlags: flags, changeNouns: texts,
  refPath: z.string().regex(/^\/(?:[\w.-]+\/)+$/).optional(),
  open: z.string().regex(/^\/[^\r\n\0]+$/).optional(), state: z.string().regex(/^\/[^\r\n\0]+$/).optional(),
}).refine(p => !["github", "gitlab"].includes(p.id) && !["gh", "glab"].includes(p.program), "Use a distinct id and CLI for a command adapter.")
  .refine(p => [p.sends, p.merges, p.drafts, p.tokens].some(items => items?.length), "Declare at least one held or recorded argv prefix.");
type CommandForge = z.output<typeof commandForge>;
const builtinProfile = z.strictObject({ id: z.enum(["github", "gitlab"]), enabled: z.boolean() });
const profilesSchema = z.union([commandForge, builtinProfile]);
export const forgeProfiles = z.array(profilesSchema).refine(profiles =>
  new Set(profiles.map(p => p.id)).size === profiles.length &&
  new Set(profiles.flatMap(p => "program" in p ? [p.program] : [])).size === profiles.filter(p => "program" in p).length,
  "Forge ids and command adapter programs must be unique.");

const builtinGithub: ForgeAdapter = {
  id: "github", kind: "github", program: "gh", enabled: true, refs: githubRefs, credentialFiles: [".config/gh/hosts.yml"],
  classify(args) {
    const merge = githubMerge(args);
    if (merge) return merge;
    const [group, verb] = positionals(args, ["--hostname", "-h"]);
    if (group === "auth" && (verb === "token" || verb === "status" && args.some(arg => /^(?:--show-token(?:=true)?|-t)$/.test(arg)))) {
      return { kind: "credential", target: option(args, "--hostname") ?? "GitHub authentication token" };
    }
    const send = githubSend(args);
    if (send) return { kind: "send", target: send };
    if (args[0] === "pr" && args[1] === "create" && args.includes("--draft")) return { kind: "draft", target: "draft pull request" };
  },
  consentShape: githubShape, prBase: githubBase, defaultBranch: githubDefault, state: githubState,
  openDraft(run, q) {
    return run("gh", q.cwd, ["pr", "create", "--draft", "--repo", q.remote,
      "--base", q.base, "--head", q.head, "--title", q.title, "--body", q.body]);
  },
  probe: (run, cwd) => probe(run, cwd, "gh", [githubRefs.defaultHost]),
};

export function probe(run: RunForge, cwd: string, program: string, knownHosts: Iterable<string>, auth = true): ForgeProbe {
  const version = run(program, cwd, ["--version"]);
  const status = auth && version !== undefined ? run(program, cwd, ["auth", "status"]) : undefined;
  const looksLikeHost = /^[\w-]+(?:\.[\w-]+)+(?:\:\d+)?$/;
  const authenticated = new Set(status?.split(/\r?\n/).filter(line => looksLikeHost.test(line)));
  const hosts = new Set([...knownHosts, ...authenticated].filter(host => looksLikeHost.test(host)));
  return { installed: version !== undefined, version,
    hosts: [...hosts].map(host => ({ host, authed: authenticated.has(host) ? true : "unknown" })) };
}

export function prefixLength(args: readonly string[], prefixes?: readonly string[]): number {
  return Math.max(0, ...(prefixes ?? []).map(prefix => {
    const words = prefix.split(" ");
    return words.every((word, index) => args[index] === word) ? words.length : 0;
  }));
}

export const targetOf = (repository: string | undefined, selector: string, refs: ForgeRefs) =>
  repository && !selector.startsWith("https://") ? `${repository}${refs.separator}${selector}` : selector;

function commandAdapter(profile: CommandForge): ForgeAdapter {
  const like = profile.like === "github";
  const hosts = new Set(profile.remotes?.map(remote => remote.replace(/^https?:\/\//, "").split("/")[0]));
  const defaultHost = hosts.size === 1 && /^[\w.:-]+$/.test([...hosts][0]) ? [...hosts][0].toLowerCase() : undefined;
  const refs: ForgeRefs = like ? { ...githubRefs, defaultHost, nouns: profile.changeNouns ?? [...githubRefs.nouns, "change"] }
    : { path: profile.refPath ?? "/changes/", separator: "#", nouns: profile.changeNouns ?? ["change"], defaultHost };
  const repositoryFlags = profile.repositoryFlags ?? (like ? ["-R", "--repo"] : []);
  const bodyFlags = profile.bodyFlags ?? (like ? ["-b", "--body"] : []);
  const leadingFlags = [...repositoryFlags, ...(like ? ["--host"] : [])];
  const split = (args: readonly string[]) => {
    let count = 0;
    while (args[count]?.startsWith("-")) {
      const arg = args[count];
      if (leadingFlags.includes(arg)) count += 2;
      else if (leadingFlags.some(flag => arg.startsWith(flag + "="))) count++;
      else break;
    }
    return args.slice(count);
  };
  const details = (original: readonly string[], args: readonly string[], length: number) => {
    const tail = args.slice(length), repository = option(original, ...repositoryFlags);
    const selector = positionals(tail, [...repositoryFlags, ...bodyFlags, "-F", "--body-file", "-t", "--title"])[0] ?? "current change";
    return { repository, selector, target: targetOf(repository, selector, refs) };
  };
  const comment = (args: readonly string[]) => prefixLength(args, profile.comments) || (like ? prefixLength(args, ["pr comment"]) : 0);
  return {
    id: profile.id, program: profile.program, kind: "command", refs, enabled: profile.enabled !== false, profile,
    classify(original) {
      const args = split(original);
      const merge = prefixLength(args, profile.merges), send = prefixLength(args, profile.sends);
      const draft = prefixLength(args, profile.drafts), token = prefixLength(args, profile.tokens);
      if (token) return { kind: "credential", target: `${profile.id} authentication token` };
      const commenting = comment(args);
      const body = commenting ? option(args, ...bodyFlags)?.trim() : undefined;
      const opaqueBody = commenting && like && option(args, "-F", "--body-file") !== undefined;
      if (merge || (body && profile.mergeComments?.includes(body)) || opaqueBody && profile.mergeComments?.length) {
        return { kind: "merge", ...details(original, args, merge || commenting), forceHold: true };
      }
      const publish = draft && args.slice(draft, args.includes("--") ? args.indexOf("--") : undefined)
        .some(arg => profile.draftToSend?.includes(arg.split("=")[0]));
      if (send || publish) return { kind: "send", ...details(original, args, send || draft) };
      if (draft) return { kind: "draft", target: `${profile.id} draft change` };
    },
    consentShape(args) {
      const effect = this.classify(args);
      if (!effect || !["merge", "send"].includes(effect.kind)) return;
      if (!effect.repository && !effect.selector?.startsWith("https://")) return;
      if (like) {
        const shape = githubShape(args);
        if (shape && (shape.name === "merge") === (effect.kind === "merge")) return shape;
      }
      const length = effect.kind === "merge" ? prefixLength(args, profile.merges) : comment(args);
      if (!length) return;
      const tail = args.slice(length);
      if (effect.kind === "merge") return flagsMatch(tail, repositoryFlags) ? { name: "merge" } : undefined;
      const body = option(tail, ...bodyFlags);
      if (body?.trim() && flagsMatch(tail, [...repositoryFlags, ...bodyFlags])) return { name: "comment", body };
    },
    probe: (run, cwd) => probe(run, cwd, profile.program, hosts, false),
  };
}

export function forgeAdapters(profiles: readonly unknown[] = []): ForgeAdapter[] {
  const invalidIds = new Set<string>();
  const parsed = profiles.map(profile => {
    const result = profilesSchema.safeParse(profile);
    const raw = profile as { id?: unknown; program?: unknown } | null;
    if (!result.success && typeof raw?.program === "string") invalidIds.add(raw.program.split("/").at(-1)!);
    return result.success ? result.data : undefined;
  });
  const builtin = [builtinGithub, gitlab].map(adapter => ({ ...adapter,
    enabled: !parsed.some(p => p?.id === adapter.id && p.enabled === false) }));
  const commands = parsed.flatMap(p => p && "program" in p ? [commandAdapter(p)] : []);
  for (const adapter of commands) {
    if (commands.some(other => other !== adapter && (other.id === adapter.id || other.program === adapter.program))) invalidIds.add(adapter.program);
  }
  const invalid = [...invalidIds].map((program): ForgeAdapter => ({
    id: program, program, kind: "command", enabled: true, invalid: true, refs: githubRefs,
    classify: () => ({ kind: "send", target: `${program}: invalid forge profile` }), consentShape: () => undefined,
    probe: () => ({ installed: false, hosts: [] }),
  }));
  return [...invalid, ...builtin, ...commands].filter((adapter, i, all) =>
    all.findIndex(item => item.program === adapter.program) === i);
}

export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const repoWord = "[\\w.-]+(?:/[\\w.-]+)*";
export function forgeReferences(text: string, refs: ForgeRefs, qualifiedOnly = false): string[] {
  const sep = escapeRegex(refs.separator);
  const url = `https://([\\w.:-]+)/(${repoWord})${escapeRegex(refs.path)}(\\d+)\\b`;
  const qualified = `(?<![\\w./@-])(${repoWord}/[\\w.-]+)${sep}(\\d+)\\b`;
  const short = `\\b(?:${refs.nouns.map(escapeRegex).join("|")})\\s*${sep}?(\\d+)\\b|(?<![\\w/])${sep}(\\d+)\\b`;
  return [...text.matchAll(new RegExp(`${url}|${qualified}${qualifiedOnly ? "" : "|" + short}`, "gi"))]
    .map(m => m[1] ? `${m[1]}/${m[2]}${refs.separator}${m[3]}` : m[4] ? `${m[4]}${refs.separator}${m[5]}` : m[6] ?? m[7]);
}

export function matchesForgeReference(target: string, text: string, preceding: string, refs: ForgeRefs, implicit: boolean) {
  const sep = escapeRegex(refs.separator);
  const url = `https://[\\w.:-]+/${repoWord}${escapeRegex(refs.path)}\\d+`;
  if (!new RegExp(`^(?:\\d+|${repoWord}/[\\w.-]+${sep}\\d+|${url})$`, "i").test(target)) return false;
  const expected = /^\d+$/.test(target) ? target : forgeReferences(target, refs, true)[0]?.toLowerCase();
  if (!expected || !implicit && /^\d+$/.test(expected)) return false;
  const named = forgeReferences(text, refs);
  const number = new RegExp(`${sep}(\\d+)$`).exec(expected)?.[1];
  const equivalent = (ref: string) => {
    const actual = ref.toLowerCase();
    return actual === expected || (!!refs.defaultHost && actual === `${refs.defaultHost}/${expected}`);
  };
  if (number && named.length && named.every(ref => ref === number)) {
    const shown = forgeReferences(preceding, refs, true).filter(ref => ref.endsWith(refs.separator + number));
    return shown.length > 0 && shown.every(equivalent);
  }
  const candidates = named.length ? named : forgeReferences(preceding, refs);
  return candidates.length > 0 && candidates.every(ref => ref.toLowerCase() === expected);
}
