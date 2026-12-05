import { escapeRegex, profilesSchema, recipePrefixes, recipeSlot, writeCapabilities, type CommandForge, type WriteCapability } from "./forge-profile.ts";
export type { WriteCapability } from "./forge-profile.ts";
import { flagsMatch, option, positionals } from "./argv.ts";
import { githubBase, githubCompare, githubDefault, githubDraft, githubDeploys, githubFind, githubMerge, githubRefs, githubSend, githubShape, githubState, githubWatch } from "./forge-github.ts";
import { gitlab } from "./forge-gitlab.ts";
import { forgeChange, type FindChange, type ForgeDeploy, type ForgeEvent, type ForgePage, type WatchedChange, type WatchedCommit } from "./forge-events.ts";

export type ForgeEffect = { kind: "send" | "merge" | "draft" | "credential"; target: string; destination?: string;
  selector?: string; repository?: string; forceHold?: boolean };
export type ForgeShape = { name: "comment" | "review" | "ready" | "review-request" | "merge"; body?: string; reviewers?: readonly string[] };
export type ForgeRefs = { path: string; separator: string; nouns: readonly string[]; defaultHost?: string };
export type ForgeLookup = { cwd: string; repository?: string; selector: string };
export type ForgeState = { state: "draft" | "open" | "merged" | "closed"; head?: string };
export type RunForge = (program: string, cwd: string, args: readonly string[]) => string | undefined;
export type RunForgeAsync = (program: string, cwd: string, args: readonly string[]) => Promise<string | undefined>;
export type DraftRequest = { cwd: string; remote: string; base: string; head: string; title: string; body: string };

export type ForgeCapability = "watch" | "deploys" | WriteCapability;
export type ForgeRecipe = { capability: WriteCapability; argv: readonly string[] };
type ReadBatch<K extends string, T> = { cwd: string; cursor: string; textBytes: number; readViewer?: boolean } & Record<K, readonly T[]>;

export interface ForgeAdapter {
  id: string;
  kind: "github" | "gitlab" | "command";
  program: string;
  enabled: boolean;
  refs: ForgeRefs;
  capabilities: readonly ForgeCapability[];
  recipes: readonly ForgeRecipe[];
  watch?(run: RunForgeAsync, query: ReadBatch<"changes", WatchedChange>): Promise<ForgePage<ForgeEvent>>;
  deploys?(run: RunForgeAsync, query: ReadBatch<"commits", WatchedCommit> & {
    byRepository?: boolean; githubWindow?: { since: number; known(repository: string, ids: number[]): Map<number, ForgeDeploy[]> };
  }): Promise<ForgePage<ForgeDeploy>>;
  compare?(run: RunForgeAsync, query: { cwd: string; repository: string; before: string; sha: string; needed: ReadonlySet<string> }): Promise<Iterable<string>>;
  find?(run: RunForgeAsync, query: FindChange): Promise<string | undefined>;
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

const builtinGithub: ForgeAdapter = {
  id: "github", kind: "github", program: "gh", enabled: true, refs: githubRefs, credentialFiles: [".config/gh/hosts.yml"],
  capabilities: ["watch", "reply", "resolve", "rereview", "merge", "queue", "deploys"],
  recipes: [
    { capability: "reply", argv: ["gh", "api", "--hostname", "{host}", "-X", "POST", "repos/{repository}/pulls/{number}/comments/{comment}/replies", "-f", "body={body}"] },
    { capability: "resolve", argv: ["gh", "api", "graphql", "--hostname", "{host}", "-f",
      "query=mutation($thread: ID!) { resolveReviewThread(input: {threadId: $thread}) { thread { id } } }", "-f", "thread={thread}"] },
    { capability: "rereview", argv: ["gh", "pr", "edit", "{change}", "--add-reviewer", "{reviewer}"] },
    { capability: "merge", argv: ["gh", "pr", "merge", "{change}"] },
    { capability: "queue", argv: ["gh", "pr", "merge", "{change}", "--auto"] },
  ],
  watch: githubWatch, deploys: githubDeploys, compare: githubCompare, find: githubFind,
  classify(args) {
    const merge = githubMerge(args);
    if (merge) return merge;
    const [group, verb] = positionals(args, ["--hostname", "-h", "-R", "--repo"]);
    if (group === "auth" && (verb === "token" || verb === "status" && args.some(arg => /^(?:--show-token(?:=true)?|-t)$/.test(arg)))) {
      return { kind: "credential", target: option(args, "--hostname") ?? "GitHub authentication token" };
    }
    const send = githubSend(args);
    if (send) return { kind: "send", target: send };
    if (group === "pr" && verb === "create" && githubDraft(args)) return { kind: "draft", target: "draft pull request" };
  },
  consentShape: githubShape, prBase: githubBase, defaultBranch: githubDefault, state: githubState,
  openDraft(run, q) {
    return run("gh", q.cwd, ["pr", "create", "--draft", "--repo", q.remote,
      "--base", q.base, "--head", q.head, "--title", q.title, "--body", q.body]);
  },
  probe: (run, cwd) => probe(run, cwd, "gh", [githubRefs.defaultHost]),
};

export function renderForgeRecipe(adapter: ForgeAdapter, capability: WriteCapability,
  input: { change: string; thread?: string; comment?: string; reviewer?: string; body?: string }): string[] {
  const recipe = adapter.recipes.find(item => item.capability === capability);
  if (!recipe) throw new Error(`This forge does not advertise ${capability}.`);
  const ref = forgeChange(input.change, adapter.refs.path);
  const command = adapter.kind === "command";
  const values: Record<string, string | undefined> = {
    ...input, change: ref.change, host: ref.host, repository: ref.path, repositoryUrl: ref.url,
    project: encodeURIComponent(ref.path), number: ref.selector,
  };
  const endOfFlags = recipe.argv.indexOf("--");
  return recipe.argv.map((arg, index) => arg.replace(command ? recipeSlot : /\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    const positionalBody = command && arg === "{body}" && (endOfFlags < 0 || index < endOfFlags);
    if (!value || value.includes("\0") || value.startsWith("-") && (name !== "body" || positionalBody) ||
      ["thread", "comment"].includes(name) && !/^[\w.+=:-]+$/.test(value) ||
      name === "reviewer" && !/^@?[\w.-]+(?:\/[\w.-]+)?$/.test(value)) throw new Error(`Invalid or missing forge recipe slot: ${name}.`);
    return !command && adapter.kind === "gitlab" && name === "thread" ? encodeURIComponent(value) : value;
  }));
}

export function probe(run: RunForge, cwd: string, program: string, knownHosts: Iterable<string>, auth = true): ForgeProbe {
  const version = run(program, cwd, ["--version"]);
  const status = auth && version !== undefined ? run(program, cwd, ["auth", "status"]) : undefined;
  const looksLikeHost = /^[\w-]+(?:\.[\w-]+)+(?:\:\d+)?$/;
  const authenticated = new Set(status?.split(/\r?\n/).filter(line => looksLikeHost.test(line)));
  const hosts = new Set([...knownHosts, ...authenticated].filter(host => looksLikeHost.test(host)));
  return { installed: version !== undefined, version,
    hosts: [...hosts].map(host => ({ host, authed: authenticated.has(host) ? true : "unknown" })) };
}

function positionalsBeforeVerb(args: readonly string[], valueFlags: readonly string[]) {
  let index = 0;
  while (args[index]?.startsWith("-")) {
    const flag = args[index++];
    if (flag === "--") break;
    if (valueFlags.includes(flag)) index++;
  }
  return args.slice(index);
}

function* leadingVerbStarts(args: readonly string[]) {
  for (let index = 0; index < args.length;) {
    yield index;
    const word = args[index++];
    if (word === "--") {
      yield index;
      return;
    }
    if (!word.startsWith("-")) {
      const previous = args[index - 2];
      if (!previous?.startsWith("-") || previous.includes("=")) return;
    }
  }
}

const effectRank: Record<ForgeEffect["kind"], number> = { draft: 0, send: 1, merge: 2, credential: 3 };

function prefixLength(args: readonly string[], prefixes?: readonly string[]): number {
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
  const globals = [...new Set([...repositoryFlags, "-R", "--repo", ...(like ? ["--host"] : [])])];
  const split = (args: readonly string[]) => positionalsBeforeVerb(args, globals);
  const stripGlobals = (args: readonly string[]) => args.flatMap((arg, i) =>
    globals.includes(arg.split("=")[0]) || globals.includes(args[i - 1]) ? [] : [arg]);
  const details = (original: readonly string[], args: readonly string[], length: number) => {
    const tail = args.slice(length), repository = option(original, ...repositoryFlags);
    const selector = positionals(tail, [...repositoryFlags, ...bodyFlags, "-F", "--body-file", "-t", "--title"])[0] ?? "current change";
    return { repository, selector, target: targetOf(repository, selector, refs) };
  };
  const comment = (args: readonly string[]) => prefixLength(args, profile.comments) || (like ? prefixLength(args, ["pr comment"]) : 0);
  const sends = [...(profile.sends ?? []), ...recipePrefixes(profile, "reply", "resolve", "rereview")];
  const merges = [...(profile.merges ?? []), ...recipePrefixes(profile, "merge", "queue")];
  const recipes = writeCapabilities.flatMap(capability => profile.recipes?.[capability]
    ? [{ capability, argv: [profile.program, ...profile.recipes[capability].split(" ")] }] : []);
  const prefixes = [...merges, ...sends, ...(profile.drafts ?? []), ...(profile.tokens ?? []), ...(profile.comments ?? [])];
  const firstWords = new Set([...prefixes.map(prefix => prefix.split(" ")[0]), ...(like ? ["pr"] : [])]);

  function classifyAt(original: readonly string[], args: readonly string[]): ForgeEffect | undefined {
    const mergeArgs = stripGlobals(args);
    const directMerge = prefixLength(args, merges);
    const merge = directMerge || prefixLength(mergeArgs, merges), send = prefixLength(args, sends);
    const draft = prefixLength(args, profile.drafts), token = prefixLength(args, profile.tokens);
    if (token) return { kind: "credential", target: `${profile.id} authentication token` };
    const dynamic = args[0]?.includes("\0") || prefixes.some(prefix => {
      const words = prefix.split(" ");
      return words.some((_, i) => args[i]?.includes("\0") && words.slice(0, i).every((word, j) => args[j] === word));
    });
    if (dynamic) return { kind: "merge", target: `${profile.id} (unresolved verb)` };
    const commenting = comment(args);
    const body = commenting ? option(args, ...bodyFlags)?.trim() : undefined;
    const opaqueBody = commenting && like && option(args, "-F", "--body-file") !== undefined;
    if (merge || (body && profile.mergeComments?.includes(body)) || opaqueBody && profile.mergeComments?.length) {
      return { kind: "merge", ...details(original, merge && !directMerge ? mergeArgs : args, merge || commenting), forceHold: true };
    }
    const publish = draft && args.slice(draft, args.includes("--") ? args.indexOf("--") : undefined)
      .some(arg => profile.draftToSend?.includes(arg.split("=")[0]));
    if (send || publish) return { kind: "send", ...details(original, args, send || draft) };
    if (draft) return { kind: "draft", target: `${profile.id} draft change` };
  }

  function classify(original: readonly string[]) {
    const args = split(original), direct = original.length - args.length;
    let effect = classifyAt(original, args), start = direct;
    for (const index of leadingVerbStarts(original)) {
      if (effect?.kind === "credential") break;
      const word = original[index];
      const unresolvedVerb = word?.includes("\0") && !globals.includes(original[index - 1]);
      if (index === direct || (!unresolvedVerb && !firstWords.has(word))) continue;
      const candidate = classifyAt(original, original.slice(index));
      if (candidate && (!effect || effectRank[candidate.kind] > effectRank[effect.kind])) {
        effect = candidate;
        start = index;
      }
    }
    return { effect, args, direct: start === direct };
  }

  return {
    id: profile.id, program: profile.program, kind: "command", refs, enabled: profile.enabled !== false, profile, recipes,
    capabilities: [...(profile.events ? ["watch" as const] : []), ...(profile.deploys ? ["deploys" as const] : []), ...recipes.map(r => r.capability)],
    classify: args => classify(args).effect,
    consentShape(original) {
      const { effect, args, direct } = classify(original);
      // A guessed flag value can justify holding a call, not binding typed consent.
      if (!direct || !effect || !["merge", "send"].includes(effect.kind)) return;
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
  const invalid = [...invalidIds].map((program): ForgeAdapter => {
    const original = builtin.find(adapter => adapter.program === program);
    return {
      id: program, program, kind: "command", enabled: true, invalid: true, refs: original?.refs ?? githubRefs, capabilities: [], recipes: [],
      credentialFiles: original?.credentialFiles,
      classify(args) {
        const kind = original?.classify(args)?.kind;
        return { kind: kind && kind !== "draft" ? kind : "merge", target: `${program}: invalid forge profile`, forceHold: true };
      },
      consentShape: () => undefined, probe: () => ({ installed: false, hosts: [] }),
    };
  });
  return [...invalid, ...builtin, ...commands].filter((adapter, i, all) =>
    all.findIndex(item => item.program === adapter.program) === i);
}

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
