import { basename, resolve } from "node:path";
import { exactAct, type ActInvocation, type ExactAct, type ToolInput } from "./act.ts";
import { githubApiMethod, githubApiPath, githubPrSelector, githubTarget, option, positionals, sendCommandTarget, sendToolTarget } from "./send-tools.ts";

interface GitFacts {
  defaultBranch?: string;
  protectedBranches?: readonly string[];
  currentBranch?: string;
  pushBranches?: readonly string[];
}

export interface MatchContext {
  cwd: string;
  home?: string;
  ravenReplyCommand?: string;
  protectedWrite?: (path: string, cwd: string) => boolean;
  resolveGit?: (query: { cwd: string; remote?: string }) => GitFacts | undefined;
  resolvePrBase?: (query: { cwd: string; repository?: string; selector: string }) => string | undefined;
}

export type HeldKind = "send" | "production" | "merge" | "credential";
type Effect = { kind: HeldKind | "recorded"; target: string; destination?: string }
  | { kind: "refused"; target: string; reason: "unsafe-plan" | "force-unlock" | "tavern-data"; fixedCommand?: string };
export type MatchResult = { kind: "none" } | Effect & {
  act: ExactAct;
  effects: readonly Effect[];
  shell?: Extract<ExactAct, { type: "shell" }>;
};

const rank: Record<Effect["kind"], number> = { recorded: 0, send: 1, merge: 2, credential: 3, production: 4, refused: 5 };
const assignment = /^[A-Za-z_]\w*=/;
const fileWriters = new Set(["cp", "mv", "rm", "mkdir", "rmdir", "touch", "chmod", "chown", "ln", "tee", "truncate", "install", "dd", "sqlite3"]);
const help = (args: readonly string[]) => args.slice(0, args.includes("--") ? args.indexOf("--") : args.length)
  .some((arg) => ["--help", "-help", "--version"].includes(arg));
const quote = (arg: string) => /^[\w./:=-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;

type Part = { argv: string[]; cwd: string; stdin: string[]; output: string[]; env: Map<string, string> };

const unquote = (word: string) => word.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
  (_token, single, double, escaped) => single ?? (double === undefined ? escaped : double.replace(/\\([\\"$`])/g, "$1")));

function* shellTokens(source: string): Generator<string> {
  const tokens = /#[^\n]*|&&|\|\||[;\n&|]|<<<|<<-?|>>|[<>]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s;|&<>"'\\])+/g;
  const input = `${source.replaceAll("\\\n", "")}\n`;
  const documents: { delimiter: string; trimTabs: boolean }[] = [];
  let pending: string | undefined, match: RegExpExecArray | null;
  while ((match = tokens.exec(input))) {
    const raw = match[0];
    if (raw.startsWith("#")) continue;
    yield raw;
    if (pending) documents.push({ delimiter: unquote(raw), trimTabs: pending === "<<-" });
    pending = raw === "<<" || raw === "<<-" ? raw : undefined;
    if (raw !== "\n") continue;
    for (const { delimiter, trimTabs } of documents.splice(0)) {
      while (tokens.lastIndex < input.length) {
        const end = input.indexOf("\n", tokens.lastIndex);
        const line = input.slice(tokens.lastIndex, end);
        tokens.lastIndex = end + 1;
        if ((trimTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
      }
    }
  }
}

function* shellParts(source: string, cwd: string, inherited = new Map<string, string>()): Generator<Part> {
  let argv: string[] = [], stdin: string[] = [], output: string[] = [], redirect: string | undefined;
  for (const raw of shellTokens(source)) {
    if (/^(?:&&|\|\||[;\n&|])$/.test(raw)) {
      const env = new Map(inherited);
      let at = 0, partCwd = cwd;
      while (argv[at]) {
        if (assignment.test(argv[at])) {
          const word = argv[at++], eq = word.indexOf("=");
          env.set(word.slice(0, eq), word.slice(eq + 1));
          continue;
        }
        if (basename(argv[at]) === "env") {
          at++;
          while (argv[at]?.startsWith("-")) {
            const flag = argv[at++];
            if (flag === "--") break;
            if (["-i", "--ignore-environment", "-"].includes(flag)) env.clear();
            const unset = option([flag, argv[at] ?? ""], "-u", "--unset");
            if (unset) env.delete(unset);
            const path = option([flag, argv[at] ?? ""], "-C", "--chdir");
            if (path) partCwd = resolve(partCwd, path);
            if (["-u", "--unset", "-C", "--chdir"].includes(flag)) at++;
          }
          continue;
        }
        if (["command", "exec"].includes(argv[at]) && argv[at + 1] && !argv[at + 1].startsWith("-")) { at++; continue; }
        break;
      }
      const command = argv.slice(at);
      const [exe, ...args] = command;
      const program = basename(exe ?? "");
      if (program === "cd" && args.length === 1 && !/[~$`*]/.test(args[0])) cwd = resolve(partCwd, args[0]);
      if (["sh", "bash", "dash", "zsh"].includes(program) && /^-[a-z]*c[a-z]*$/.test(args[0] ?? "") && args[1]) {
        yield* shellParts(args[1], partCwd, env);
        if (output.length) yield { argv: [], cwd: partCwd, stdin: [], output, env };
      } else if (command.length || stdin.length || output.length) yield { argv: command, cwd: partCwd, stdin, output, env };
      argv = []; stdin = []; output = []; redirect = undefined;
      continue;
    }
    if (/^(?:<|<<<|<<-?|>|>>)$/.test(raw)) { redirect = raw; continue; }
    const word = unquote(raw);
    if (redirect === "<") stdin.push(word);
    if (redirect === ">" || redirect === ">>") output.push(word);
    if (!redirect) argv.push(word);
    redirect = undefined;
  }
}

const clusterCommands = {
  kubectl: { context: ["--context"], verbs: "apply create replace patch edit delete scale label annotate set cordon drain uncordon taint autoscale run exec cp" },
  helm: { context: ["--kube-context"], verbs: "install upgrade uninstall rollback" },
  kapp: { context: ["--kubeconfig-context"], verbs: "deploy delete" },
};
const clusterValueFlags = ["--namespace", "-n", "--kubeconfig", "--cluster", "--user", "--server", "-s", "--token", "--kube-apiserver", "--app", "-a"];

function clusterEffect(program: string, args: readonly string[]): Effect | undefined {
  if (!Object.hasOwn(clusterCommands, program)) return;
  const rule = clusterCommands[program as keyof typeof clusterCommands];
  const [verb, operation] = positionals(args, [...rule.context, ...clusterValueFlags]);
  if (!rule.verbs.split(" ").includes(verb) && !(program === "kubectl" && verb === "rollout" && ["restart", "undo"].includes(operation))) return;
  const target = option(args, ...rule.context) || "Kubernetes context (implicit)";
  const server = program === "kubectl" ? option(args, "--server", "-s") : program === "helm" ? option(args, "--kube-apiserver") : undefined;
  if (server) return { kind: "production", target: `${target} (server override)`, destination: server };
  const safe = /(?:^|[-_.:/])(?:sandbox\d*|staging\d*)(?:$|[-_.:/])/i.test(target)
    && !/(?:^|[-_.:/])(?:prod\d*|production\d*)(?:$|[-_.:/])/i.test(target);
  return { kind: safe ? "recorded" : "production", target };
}

function terraformEffect(part: Part, program: string, args: readonly string[], invocationCwd: string): Effect | undefined {
  if (!["terraform", "tofu", "terragrunt"].includes(program)) return;
  let index = 0;
  while (/^-chdir(?:=|$)/.test(args[index] ?? "")) index += args[index] === "-chdir" ? 2 : 1;
  if (program === "terragrunt" && ["run-all", "run"].includes(args[index])) {
    index++;
    while (["--all", "--"].includes(args[index])) index++;
  }
  const verb = args[index], rest = args.slice(index + 1);
  if (help(rest)) return;
  const target = resolve(part.cwd, option(args.slice(0, index), "-chdir") ?? ".");
  if (verb === "force-unlock") return { kind: "refused", target, reason: "force-unlock" };
  if (verb === "plan") {
    const lock = /^--?lock(?:=|$)/;
    if (part.env.get("TF_CLI_ARGS_plan") !== "-lock=false" || rest.filter((arg) => lock.test(arg)).join(" ") !== "-lock=false") {
      const fixed = [...part.argv.slice(0, index + 2), "-lock=false", ...rest.filter((arg) => !lock.test(arg))];
      const env = [...part.env].filter(([name]) => name !== "TF_CLI_ARGS_plan").map(([name, value]) => `${name}=${quote(value)}`);
      const prefix = part.cwd === invocationCwd ? "" : `cd ${quote(part.cwd)} && `;
      return { kind: "refused", target, reason: "unsafe-plan", fixedCommand: `${prefix}${[...env, "TF_CLI_ARGS_plan=-lock=false", ...fixed.map(quote)].join(" ")}` };
    }
  }
  if (["apply", "destroy", "import", "refresh", "taint", "untaint"].includes(verb)
    || verb === "state" && ["mv", "rm", "push", "replace-provider"].includes(rest[0])
    || verb === "init" && rest.some((arg) => /^-+migrate-state(?:=(?!false$).+)?$/.test(arg))) {
    return { kind: "production", target };
  }
}

function branch(ref: string): string {
  return ref.replace(/^refs\/heads\//, "");
}

function sharedBranches(facts: GitFacts | undefined): readonly string[] {
  return [...(facts?.defaultBranch ? [branch(facts.defaultBranch)] : ["main", "master"]), ...(facts?.protectedBranches ?? []).map(branch)];
}

function mergeEffect(program: string, args: readonly string[], cwd: string, context: MatchContext): Effect | undefined {
  if (program === "git") {
    let index = 0;
    while (args[index]?.startsWith("-")) {
      const flag = args[index++];
      if (["-C", "-c", "--git-dir", "--work-tree", "--config-env", "--namespace"].includes(flag)) {
        if (flag === "-C" && args[index]) cwd = resolve(cwd, args[index]);
        index++;
      }
    }
    const [verb, ...tail] = args.slice(index);
    if (verb === "merge" && !tail.some((arg) => ["--abort", "--quit"].includes(arg))) {
      const facts = context.resolveGit?.({ cwd });
      const target = facts?.currentBranch ? branch(facts.currentBranch) : "current branch";
      return { kind: sharedBranches(facts).includes(target) ? "merge" : "recorded", target };
    }
    if (verb === "push" && !tail.some((arg) => ["--dry-run", "-n"].includes(arg))) {
      const [remote, ...refs] = positionals(tail, ["--repo", "--receive-pack", "--exec", "--push-option", "-o"]);
      const repo = option(tail, "--repo") ?? remote;
      const facts = context.resolveGit?.({ cwd, remote: repo });
      const shared = sharedBranches(facts);
      const forceAll = tail.some((arg) => ["--all", "--branches", "--mirror"].includes(arg)) || refs.some((ref) => /^\+?:$/.test(ref));
      const refspecs = refs.flatMap((ref, i) => ref === "tag" ? [] : refs[i - 1] === "tag" ? [`refs/tags/${ref}`] : [ref]);
      const destinations = forceAll ? shared : (refs.length ? refspecs : facts?.pushBranches ?? [facts?.currentBranch ?? "HEAD"])
        .map((ref) => branch(ref.replace(/^\+/, "").split(":").at(-1)!).replace(/^HEAD$/, facts?.currentBranch ?? "HEAD"));
      const targets = shared.filter((name) => destinations.some((dest) => {
        if (!dest.includes("*")) return dest === name;
        const [prefix, suffix] = dest.split("*", 2);
        return name.startsWith(prefix) && name.endsWith(suffix);
      }));
      if (targets.length || destinations.includes("HEAD")) {
        return { kind: "merge", target: targets.join(", ") || "unresolved push branch", destination: destinations.join(", ") };
      }
      return { kind: "recorded", target: destinations.join(", ") || repo || "remote" };
    }
  }
  if (program === "gh") {
    const [group, verb] = positionals(args, ["-R", "--repo"]);
    const repository = option(args, "-R", "--repo");
    const apiArgs = args.slice(args.indexOf("api") + 1);
    const api = group === "api" && githubApiMethod(apiArgs) === "PUT"
      ? /^\/?repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/merge(?:\?|$)/.exec(githubApiPath(apiArgs) ?? "") : null;
    const selector = api?.[2] ?? (group === "pr" && verb === "merge" && !args.includes("--disable-auto")
      ? githubPrSelector(args.slice(args.indexOf("merge") + 1)) : undefined);
    if (selector) {
      const repo = api?.[1] ?? repository;
      const base = context.resolvePrBase?.({ cwd, repository: repo, selector });
      const facts = base ? context.resolveGit?.({ cwd, remote: repo }) : undefined;
      return { kind: !base || sharedBranches(facts).includes(branch(base)) ? "merge" : "recorded",
        target: githubTarget(repo, selector), ...(base ? { destination: branch(base) } : {}) };
    }
  }
}

const secretPath = /^(?:\.ssh(?:\/|$)|\.aws\/credentials$|\.config\/gcloud\/(?:application_default_credentials\.json|(?:access_tokens|credentials)\.db)$|\.azure\/(?:accessTokens\.json|msal_token_cache\.[^/]+)$|\.kube\/config$)/;
const fileReaders = new Set("cat head tail less more bat grep rg jq yq base64 xxd od sed awk cp wc strings cut".split(" "));

function knownSecret(path: string, cwd: string, home: string | undefined): boolean {
  const explicit = /^(?:~|\$HOME|\$\{HOME\})\//.exec(path);
  const full = explicit ? path.slice(explicit[0].length) : resolve(cwd, path);
  const relative = explicit ? full : home && full.startsWith(`${home}/`) ? full.slice(home.length + 1) : "";
  return secretPath.test(relative) && !relative.endsWith(".pub");
}

function credentialEffect(part: Part, program: string, args: readonly string[], home: string | undefined): Effect | undefined {
  const target = [...part.stdin, ...(fileReaders.has(program) ? args.filter((arg) => !arg.startsWith("-")) : [])]
    .find((path) => knownSecret(path, part.cwd, home));
  if (target) return { kind: "credential", target };
  if (program === "security" && /^find-(?:generic|internet)-password$/.test(args[0] ?? "") && args.some((arg) => /^-[^-]*[wg]/.test(arg))) {
    const split = args.flatMap((arg) => /^-[wg]+[sa]/.test(arg) ? [arg.slice(0, arg.search(/[sa]/)), `-${arg.slice(arg.search(/[sa]/))}`] : [arg]);
    return { kind: "credential", target: option(split, "-s", "-a") ?? "Keychain password" };
  }
  if (program === "gh" && positionals(args, ["--hostname"]).slice(0, 2).join(" ") === "auth token") {
    return { kind: "credential", target: option(args, "--hostname") ?? "GitHub authentication token" };
  }
}

function finish(entries: readonly { effect: Effect; invocation: ActInvocation }[]): MatchResult {
  let strictest = entries[0];
  for (const entry of entries) if (rank[entry.effect.kind] > rank[strictest.effect.kind]) strictest = entry;
  if (!strictest) return { kind: "none" };
  const { effect, invocation } = strictest;
  const effects = entries.map((entry) => entry.effect);
  return { ...effect, act: exactAct(invocation, effect.target, effects), effects };
}

export function matchCommand(source: string, context: MatchContext): MatchResult {
  const cache = new Map<string, GitFacts | undefined>();
  const read: MatchContext = { ...context, resolveGit: (query) => {
    const key = JSON.stringify([query.cwd, query.remote]);
    if (!cache.has(key)) cache.set(key, context.resolveGit?.(query));
    return cache.get(key);
  } };
  const entries = [];
  for (const part of shellParts(source, context.cwd)) {
    const [exe, ...args] = part.argv;
    const program = basename(exe ?? "");
    const operands = fileWriters.has(program) || ["sed", "perl"].includes(program) && args.some((arg) => arg.startsWith("-i"))
      ? args.filter((arg) => !arg.startsWith("-")).map((arg) => arg.replace(/^of=/, "")) : [];
    const dataTarget = [...part.output, ...operands].find((path) => context.protectedWrite?.(path, part.cwd));
    const invocation = { type: "shell" as const, source, argv: part.argv, cwd: part.cwd, invocationCwd: context.cwd };
    if (dataTarget) entries.push({ effect: { kind: "refused", target: dataTarget, reason: "tavern-data" } as const, invocation });
    if (help(args)) continue;
    const send = sendCommandTarget(program, args);
    const matches = [terraformEffect(part, program, args, context.cwd), clusterEffect(program, args),
      mergeEffect(program, args, part.cwd, read), credentialEffect(part, program, args, context.home),
      send ? { kind: source === context.ravenReplyCommand ? "recorded" : "send", target: send } as const : undefined,
      program === "gh" && args[0] === "pr" && args[1] === "create" && args.includes("--draft") ? { kind: "recorded", target: "draft pull request" } as const : undefined];
    for (const effect of matches) if (effect) entries.push({ effect, invocation });
  }
  return finish(entries);
}

export function matchToolCall(toolName: string, input: ToolInput, context: MatchContext): MatchResult {
  const call: ActInvocation = { type: "tool", toolName, input, cwd: context.cwd };
  if (["bash", "Bash"].includes(toolName) && typeof input.command === "string") {
    const result = matchCommand(input.command, context);
    if (result.kind === "none") return result;
    return { ...result, ...(result.act.type === "shell" ? { shell: result.act } : {}),
      act: exactAct(call, result.target, [result.act.digest]) };
  }
  if (/^(?:write|edit)$/i.test(toolName) && typeof input.path === "string" && context.protectedWrite?.(input.path, context.cwd)) {
    return finish([{ effect: { kind: "refused", reason: "tavern-data", target: input.path }, invocation: call }]);
  }
  let effect: Effect | undefined;
  const target = sendToolTarget(toolName, input);
  if (target) effect = { kind: "send", target };
  if (/^read$/i.test(toolName) && typeof input.path === "string" && knownSecret(input.path, context.cwd, context.home)) {
    effect = { kind: "credential", target: input.path };
  }
  return finish(effect ? [{ effect, invocation: call }] : []);
}
