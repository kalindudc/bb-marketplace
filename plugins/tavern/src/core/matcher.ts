import { basename, resolve } from "node:path";
import { exactAct, type ActInvocation, type ExactAct, type ToolInput } from "./act.ts";
import { githubApiField, githubApiMethod, githubApiPath, githubPrSelector, githubTarget, option, positionals, sendCommandTarget, sendToolTarget } from "./send-tools.ts";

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
  isSshPrivateKey?: (path: string) => boolean | undefined;
  resolveGit?: (query: { cwd: string; remote?: string }) => GitFacts | undefined;
  resolveRepositoryDefault?: (query: { cwd: string; repository: string }) => string | undefined;
  resolvePrBase?: (query: { cwd: string; repository?: string; selector: string }) => { base: string; defaultBranch?: string } | undefined;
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
const shells = new Set(["sh", "bash", "dash", "zsh"]);
const terraformPrograms = new Set(["terraform", "tofu", "terragrunt"]);
const shellKeywords = new Set(["{", "}", "!", "if", "then", "elif", "else", "do", "while", "until", "time"]);
const help = (args: readonly string[]) => args.slice(0, args.includes("--") ? args.indexOf("--") : args.length)
  .some((arg) => ["--help", "-help", "--version"].includes(arg));
const quote = (arg: string) => /^[\w./:=-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;

type Part = { argv: string[]; cwd: string; stdin: string[]; output: string[]; env: Map<string, string> };

const unquote = (word: string) => word.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
  (_token, single, double, escaped) => single ?? (double === undefined ? escaped : double.replace(/\\([\\"$`])/g, "$1")));

function* shellTokens(source: string): Generator<string> {
  const tokens = /#[^\n]*|&&|\|\||[();\n&|`]|<<<|<<-?|>>|[<>]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s();|&<>"'`\\])+/g;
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

function* quotedCommands(raw: string): Generator<string> {
  for (const [quoted] of raw.matchAll(/\\.|'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g)) {
    if (!quoted.startsWith('"')) continue;
    for (const [, substitution, backtick] of quoted.slice(1, -1).matchAll(/\\.|\$\(([^()]*)\)|`((?:\\.|[^`])*)`/g)) {
      if (substitution || backtick) yield substitution ?? backtick;
    }
  }
}

function wrappedEnv(env: Map<string, string>, prefix: readonly string[]): Map<string, string> {
  return prefix.some((word) => ["sudo", "env"].includes(basename(word))) ? new Map() : env;
}

function* shellParts(source: string, cwd: string, inherited = new Map<string, string>()): Generator<Part> {
  let argv: string[] = [], stdin: string[] = [], output: string[] = [], expansions: string[] = [], redirect: string | undefined;
  for (const raw of shellTokens(source)) {
    if (/^(?:&&|\|\||[();\n&|`])$/.test(raw)) {
      const env = new Map(inherited);
      let at = 0, partCwd = cwd;
      while (argv[at]) {
        if (shellKeywords.has(argv[at])) { at++; continue; }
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
      if (command.length || stdin.length || output.length) yield { argv: command, cwd: partCwd, stdin, output, env };
      for (const body of expansions) yield* shellParts(body, partCwd, inherited);
      for (const [i, word] of command.entries()) {
        if (!shells.has(basename(word))) continue;
        for (let j = i + 1; command[j]?.startsWith("-") && command[j] !== "--"; j++) {
          if (/^-[a-z]*c[a-z]*$/.test(command[j])) {
            if (command[j + 1]) yield* shellParts(command[j + 1], partCwd, wrappedEnv(env, command.slice(0, i)));
            break;
          }
          if (["-o", "-O", "--rcfile", "--init-file"].includes(command[j])) j++;
        }
      }
      argv = []; stdin = []; output = []; expansions = []; redirect = undefined;
      continue;
    }
    if (/^(?:<|<<<|<<-?|>|>>)$/.test(raw)) { redirect = raw; continue; }
    expansions.push(...quotedCommands(raw));
    const word = unquote(raw);
    if (redirect === "<") stdin.push(word);
    if (redirect === ">" || redirect === ">>") output.push(word);
    if (!redirect) argv.push(word);
    redirect = undefined;
  }
}

const clusterCommands = {
  kubectl: { context: ["--context"], verbs: "" },
  helm: { context: ["--kube-context"], verbs: "install upgrade uninstall rollback" },
  kapp: { context: ["--kubeconfig-context"], verbs: "deploy delete" },
};
const clusterValueFlags = ["--namespace", "-n", "--kubeconfig", "--cluster", "--user", "--server", "-s", "--token",
  "--kube-apiserver", "--app", "-a", "--as", "--as-group", "--as-uid", "--cache-dir", "--certificate-authority",
  "--client-certificate", "--client-key", "--profile", "--profile-output", "--request-timeout", "--tls-server-name",
  "--username", "--password", "--v", "-v", "--vmodule", "--kuberc"];
const kubectlReads = new Set("get describe logs top explain api-resources api-versions version config diff port-forward cluster-info wait events kustomize completion plugin options help".split(" "));

function clusterEffect(program: string, args: readonly string[]): Effect | undefined {
  if (!Object.hasOwn(clusterCommands, program)) return;
  const rule = clusterCommands[program as keyof typeof clusterCommands];
  const [verb, operation] = positionals(args, [...rule.context, ...clusterValueFlags]);
  if (!verb) return;
  if (program === "kubectl") {
    if (kubectlReads.has(verb) || verb === "auth" && operation === "can-i"
        || verb === "rollout" && ["status", "history"].includes(operation)) return;
  } else if (!rule.verbs.split(" ").includes(verb)) return;
  const target = option(args, ...rule.context) || "Kubernetes context (implicit)";
  const server = program === "kubectl" ? option(args, "--server", "-s") : program === "helm" ? option(args, "--kube-apiserver") : undefined;
  if (server !== undefined) return { kind: "production", target: `${target} (server override)`, destination: server };
  const cluster = program === "kubectl" ? option(args, "--cluster") : undefined;
  if (cluster !== undefined) return { kind: "production", target: `${target} (cluster override)`, destination: cluster };
  const safe = /(?:^|[-_.:/])(?:sandbox\d*|staging\d*)(?:$|[-_.:/])/i.test(target)
    && !/(?:^|[-_.:/])(?:prod\d*|production\d*)(?:$|[-_.:/])/i.test(target);
  return { kind: safe ? "recorded" : "production", target };
}

const terragruntValueFlags = new Set(["working-dir", "log-level", "log-format", "log-custom-format", "config", "download-dir",
  "tf-path", "source", "iam-role", "iam-assume-role-duration", "iam-assume-role-session-name", "iam-web-identity-token",
  "auth-provider-cmd", "feature", "filter", "queue-include-dir", "queue-exclude-dir", "parallelism", "experiment",
  "provider-cache-dir", "provider-cache-hostname", "provider-cache-port", "provider-cache-token",
  "provider-cache-registry-names", "modules-that-include", "include-dir", "exclude-dir"]);

function terraformEffect(part: Part, program: string, args: readonly string[], invocationCwd: string): Effect | undefined {
  if (!terraformPrograms.has(program)) return;
  const terragrunt = program === "terragrunt";
  let index = 0;
  let workingDir: string | undefined;
  let wrapper = false;
  while (index < args.length) {
    const arg = args[index];
    if (!wrapper && terragrunt && ["run", "run-all"].includes(arg)) {
      wrapper = true;
      index++;
    } else if (arg.startsWith("-")) {
      const name = arg.split("=")[0];
      const tgName = name.replace(/^--(?:terragrunt-)?/, "");
      const takesValue = name === "-chdir" || terragrunt && terragruntValueFlags.has(tgName);
      if (name === "-chdir" || terragrunt && tgName === "working-dir") {
        workingDir = arg.includes("=") ? arg.slice(name.length + 1) : args[index + 1];
      }
      index += takesValue && !arg.includes("=") ? 2 : 1;
    } else break;
  }
  const verb = terragrunt ? args[index]?.replace(/-all$/, "") : args[index];
  const rest = args.slice(index + 1);
  const target = resolve(part.cwd, workingDir ?? ".");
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
    || verb === "workspace" && rest[0] === "delete"
    || verb === "init" && rest.some((arg) => /^-+migrate-state(?:=(?!false$).+)?$/.test(arg))) {
    return { kind: "production", target };
  }
}

function decodeRef(ref: string): string | undefined {
  try { return decodeURIComponent(ref); } catch { return; }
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
      if (targets.length || destinations.some((dest) => dest === "HEAD" || /[$`]/.test(dest))) {
        return { kind: "merge", target: targets.join(", ") || "unresolved push branch", destination: destinations.join(", ") };
      }
      return { kind: "recorded", target: destinations.join(", ") || repo || "remote" };
    }
  }
  if (program === "gh") {
    const [group, verb] = positionals(args, ["-R", "--repo"]);
    const repository = option(args, "-R", "--repo");
    const apiArgs = group === "api" ? args.slice(args.indexOf("api") + 1) : [];
    const apiMethod = githubApiMethod(apiArgs);
    const endpoint = githubApiPath(apiArgs)?.replace(/^\//, "").split("?")[0];
    const api = apiMethod === "PUT" ? /^repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/merge$/.exec(endpoint ?? "") : null;
    const selector = api?.[2] ?? (group === "pr" && verb === "merge" && !args.includes("--disable-auto")
      ? githubPrSelector(args.slice(args.indexOf("merge") + 1)) : undefined);
    if (selector) {
      const repo = api?.[1] ?? repository;
      const pr = context.resolvePrBase?.({ cwd, repository: repo, selector });
      const base = pr && branch(pr.base);
      const local = base ? context.resolveGit?.({ cwd, remote: repo }) : undefined;
      const facts = pr?.defaultBranch ? { ...local, defaultBranch: pr.defaultBranch } : local;
      const admin = args.some((arg) => arg === "--admin" || arg === "--admin=true");
      return { kind: admin || !base || sharedBranches(facts).includes(base) ? "merge" : "recorded",
        target: githubTarget(repo, selector), ...(base ? { destination: base } : {}) };
    }
    if (endpoint === "graphql" && apiMethod === "POST" && apiArgs.some((arg) => /\b(?:mergePullRequest|enablePullRequestAutoMerge)\b/.test(arg))) {
      return { kind: "merge", target: "GitHub GraphQL" };
    }
    const route = /^repos\/([^/]+\/[^/]+)\/(.+)$/.exec(endpoint ?? "");
    if (route) {
      const [, repo, path] = route;
      let ref: string | undefined;
      if (path === "merges" && apiMethod === "POST") ref = githubApiField(apiArgs, "base");
      else if (path.startsWith("contents/") && apiMethod === "PUT") ref = githubApiField(apiArgs, "branch");
      else if (path.startsWith("git/refs/heads/") && apiMethod === "PATCH") ref = decodeRef(path.slice("git/refs/heads/".length));
      else return;
      const destination = ref && !/[$`{}]/.test(ref) ? branch(ref) : undefined;
      const facts = destination ? context.resolveGit?.({ cwd, remote: repo }) : undefined;
      const knownShared = !destination || sharedBranches(facts).includes(destination);
      const repositoryDefault = !knownShared && context.resolveRepositoryDefault?.({ cwd, repository: repo });
      const unresolved = context.resolveRepositoryDefault && !repositoryDefault;
      return { kind: knownShared || unresolved || destination === repositoryDefault ? "merge" : "recorded",
        target: `${repo}:${destination || path}`, ...(destination ? { destination } : {}) };
    }
  }
}

const secretPath = /^(?:\.aws\/credentials$|\.config\/gcloud\/(?:application_default_credentials\.json|(?:access_tokens|credentials)\.db)$|\.azure\/(?:accessTokens\.json|msal_token_cache\.[^/]+)$|\.kube\/config$)/;
const fileReaders = new Set("cat head tail less more bat grep rg jq yq base64 xxd od sed awk cp wc strings cut".split(" "));

function knownSecret(path: string, cwd: string, context: MatchContext): boolean {
  const home = context.home;
  const explicit = /^(?:~|\$HOME|\$\{HOME\})\//.exec(path);
  const full = explicit && home ? resolve(home, path.slice(explicit[0].length)) : resolve(cwd, path);
  const relative = home && full.startsWith(`${home}/`) ? full.slice(home.length + 1) : explicit ? path.slice(explicit[0].length) : "";
  if (relative.startsWith(".ssh/")) {
    if (relative.endsWith(".pub")) return false;
    const key = home ? context.isSshPrivateKey?.(full) : undefined;
    return key || (key === undefined && /^\.ssh\/id_[\w-]+$/.test(relative));
  }
  return secretPath.test(relative);
}

function isGuardedProgram(program: string): boolean {
  return Object.hasOwn(clusterCommands, program) || terraformPrograms.has(program) || fileWriters.has(program) || fileReaders.has(program)
    || ["git", "gh", "security", "perl", "bb", "tg", "mcporter", "agent-slack", "slack", "slack-cli", "slack-send",
      "gmail", "mail-send", "mail", "mailx", "sendmail", "mutt"].includes(program);
}

function credentialEffect(part: Part, program: string, args: readonly string[], context: MatchContext): Effect | undefined {
  const target = fileReaders.has(program) ? args.find((arg) => !arg.startsWith("-") && knownSecret(arg, part.cwd, context)) : undefined;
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
  const entries: { effect: Effect; invocation: ActInvocation }[] = [];
  for (const part of shellParts(source, context.cwd)) {
    const invocation = { type: "shell" as const, source, argv: part.argv, cwd: part.cwd, invocationCwd: context.cwd };
    const add = (effect: Effect | undefined) => { if (effect) entries.push({ effect, invocation }); };
    const refuseData = (paths: readonly string[]) => {
      const target = paths.find((path) => context.protectedWrite?.(path, part.cwd));
      if (target) add({ kind: "refused", target, reason: "tavern-data" });
    };
    refuseData(part.output);
    const stdin = part.stdin.find((path) => knownSecret(path, part.cwd, context));
    if (stdin) add({ kind: "credential", target: stdin });
    for (const [index, word] of part.argv.entries()) {
      const program = basename(word);
      if (!isGuardedProgram(program)) continue;
      const argv = part.argv.slice(index), args = argv.slice(1);
      if (fileWriters.has(program) || ["sed", "perl"].includes(program) && args.some((arg) => arg.startsWith("-i"))) {
        refuseData(args.filter((arg) => !arg.startsWith("-")).map((arg) => arg.replace(/^of=/, "")));
      }
      if (Object.hasOwn(clusterCommands, program)) add(clusterEffect(program, args));
      else if (terraformPrograms.has(program)) {
        const env = wrappedEnv(part.env, part.argv.slice(0, index));
        add(terraformEffect({ ...part, argv, env }, program, args, context.cwd));
      }
      else if (!help(args)) {
        add(mergeEffect(program, args, part.cwd, read));
        add(credentialEffect(part, program, args, context));
        const send = sendCommandTarget(program, args);
        if (send) add({ kind: source === context.ravenReplyCommand ? "recorded" : "send", target: send });
        if (program === "gh" && args[0] === "pr" && args[1] === "create" && args.includes("--draft")) {
          add({ kind: "recorded", target: "draft pull request" });
        }
      }
    }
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
  if (/^read$/i.test(toolName) && typeof input.path === "string" && knownSecret(input.path, context.cwd, context)) {
    effect = { kind: "credential", target: input.path };
  }
  return finish(effect ? [{ effect, invocation: call }] : []);
}
