import { basename, resolve } from "node:path";
import { exactAct, type ActInvocation, type ExactAct, type ToolInput } from "./act.ts";
import { option, positionals } from "./argv.ts";
import { forgeAdapters, type ForgeAdapter, type ForgeLookup, type RunForge } from "./forges.ts";
import { githubApiMethod, githubApiPath } from "./forge-github.ts";
import { sendCommand, sendToolTarget, type SendCommands, type SendTools } from "./send-tools.ts";

export type GuardPolicy = { profiles: readonly unknown[]; sendCommands: SendCommands; sendTools: SendTools };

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
  policy?: GuardPolicy;
  runForge?: RunForge;
  holdForgeMerges?: boolean;
  protectedWrite?: (path: string, cwd: string) => boolean;
  isSshPrivateKey?: (path: string) => boolean | undefined;
  resolveGit?: (query: { cwd: string; remote?: string }) => GitFacts | undefined;
  resolveRepositoryDefault?: (query: { cwd: string; repository: string }) => string | undefined;
  resolvePrBase?: (query: { cwd: string; repository?: string; selector: string }) => { base: string; defaultBranch?: string } | undefined;
}

export type HeldKind = "send" | "production" | "merge" | "credential";
export type ForgeQuery = { id: string; repository?: string; selector: string };
type Effect = { kind: HeldKind | "recorded"; target: string; destination?: string; forge?: ForgeQuery }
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

type Part = { argv: string[]; forgeArgv: string[]; cwd: string; stdin: string[]; output: string[]; env: Map<string, string> };

function expandedWord(raw: string) {
  return [...raw.matchAll(/\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|[^"'\\]/g)]
    .some(([chunk]) => !chunk.startsWith("'") && !chunk.startsWith("\\") &&
      (chunk.startsWith('"') ? /[$`]/.test(chunk.replace(/\\[\s\S]/g, "")) : /[$*?~]/.test(chunk)));
}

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
  let argv: string[] = [], forgeArgv: string[] = [], stdin: string[] = [], output: string[] = [], expansions: string[] = [], redirect: string | undefined;
  for (const raw of shellTokens(source)) {
    if (/^(?:&&|\|\||[();\n&|`])$/.test(raw)) {
      if (raw === "`" && argv.length) {
        argv.push("\0");
        forgeArgv.push("\0");
      }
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
      const forWords = command[0] === "for" && /^[a-zA-Z_]\w*$/.test(command[1] ?? "") &&
        command[2] === "in" && forgeArgv.slice(at).every(word => !word.includes("\0")) &&
        (raw === ";" || raw === "\n");
      const [exe, ...args] = command;
      const program = basename(exe ?? "");
      if (program === "cd" && args.length === 1 && !/[~$`*]/.test(args[0])) cwd = resolve(partCwd, args[0]);
      const executable = forWords ? [] : command;
      if (executable.length || stdin.length || output.length) yield { argv: executable, forgeArgv: forWords ? [] : forgeArgv.slice(at), cwd: partCwd, stdin, output, env };
      for (const body of expansions) yield* shellParts(body, partCwd, inherited);
      for (const [i, word] of executable.entries()) {
        if (!shells.has(basename(word))) continue;
        for (let j = i + 1; command[j]?.startsWith("-") && command[j] !== "--"; j++) {
          if (/^-[a-z]*c[a-z]*$/.test(command[j])) {
            if (command[j + 1]) yield* shellParts(command[j + 1], partCwd, wrappedEnv(env, command.slice(0, i)));
            break;
          }
          if (["-o", "-O", "--rcfile", "--init-file"].includes(command[j])) j++;
        }
      }
      argv = []; forgeArgv = []; stdin = []; output = []; expansions = []; redirect = undefined;
      continue;
    }
    if (/^(?:<|<<<|<<-?|>|>>)$/.test(raw)) { redirect = raw; continue; }
    expansions.push(...quotedCommands(raw));
    const word = unquote(raw);
    if (redirect === "<") stdin.push(word);
    if (redirect === ">" || redirect === ">>") output.push(word);
    if (!redirect) {
      argv.push(word);
      forgeArgv.push(expandedWord(raw) ? word + "\0" : word);
    }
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

function clusterInvocation(program: keyof typeof clusterCommands, args: readonly string[]) {
  const rule = clusterCommands[program];
  const [verb, operation] = positionals(args, [...rule.context, ...clusterValueFlags]);
  return { rule, verb, operation };
}

function clusterEffect(program: string, args: readonly string[]): Effect | undefined {
  if (!Object.hasOwn(clusterCommands, program)) return;
  const { rule, verb, operation } = clusterInvocation(program as keyof typeof clusterCommands, args);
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
  return { kind: clusterContextKind(target) === "production" ? "production" : "recorded", target };
}

export function clusterContextKind(name: string): "production" | "staging" | "sandbox" {
  if (/(?:^|[-_.:/])(?:prod\d*|production\d*)(?:$|[-_.:/])/i.test(name)) return "production";
  if (/(?:^|[-_.:/])sandbox\d*(?:$|[-_.:/])/i.test(name) ||
      /^(?:(?:kind|k3d)-[\w.-]+|minikube|docker-desktop|orbstack|rancher-desktop)$/.test(name)) return "sandbox";
  return /(?:^|[-_.:/])staging\d*(?:$|[-_.:/])/i.test(name) ? "staging" : "production";
}

const terragruntValueFlags = new Set(["working-dir", "log-level", "log-format", "log-custom-format", "config", "download-dir",
  "tf-path", "source", "iam-role", "iam-assume-role-duration", "iam-assume-role-session-name", "iam-web-identity-token",
  "auth-provider-cmd", "feature", "filter", "queue-include-dir", "queue-exclude-dir", "parallelism", "experiment",
  "provider-cache-dir", "provider-cache-hostname", "provider-cache-port", "provider-cache-token",
  "provider-cache-registry-names", "modules-that-include", "include-dir", "exclude-dir"]);

function terraformInvocation(program: string, args: readonly string[]) {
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
  return { index, workingDir, verb, rest: args.slice(index + 1) };
}

function terraformEffect(part: Part, program: string, args: readonly string[], invocationCwd: string): Effect | undefined {
  if (!terraformPrograms.has(program)) return;
  const { index, workingDir, verb, rest } = terraformInvocation(program, args);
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

export function productionDetails(match: Exclude<MatchResult, { kind: "none" }>) {
  if (match.kind !== "production") return;
  const shell = match.shell ?? match.act;
  if (shell.type !== "shell" || !Array.isArray(shell.argv)) return;
  const more = match.effects.filter(effect => effect.kind === "production").length - 1;
  const tail = more > 0 ? ` · +${more} more` : "";
  for (const [index, word] of shell.argv.entries()) {
    const program = basename(word);
    const args = shell.argv.slice(index + 1);
    if (Object.hasOwn(clusterCommands, program)) {
      const effect = clusterEffect(program, args);
      if (effect?.kind !== "production" || effect.target !== match.target) continue;
      const { rule, verb, operation } = clusterInvocation(program as keyof typeof clusterCommands, args);
      const command = verb === "rollout" && operation ? `${program} rollout ${operation}` : `${program} ${verb}`;
      const namespace = option(args, "--namespace", "-n");
      return { summary: `${command} · ${match.target} · ${namespace ? `namespace ${namespace}` : "namespace not specified"}${tail}`,
        scope: { context: option(args, ...rule.context) || null, namespace: namespace || null,
          ...(effect.destination && { override: effect.destination }) } };
    }
    if (terraformPrograms.has(program)) {
      const { verb, rest, workingDir } = terraformInvocation(program, args);
      if (!verb || resolve(shell.cwd, workingDir ?? ".") !== match.target) continue;
      const operation = ["state", "workspace"].includes(verb) ? ` ${rest[0]}` : "";
      const part = [...shellParts(shell.source, shell.invocationCwd)].find(part => part.cwd === shell.cwd &&
        part.argv.length === shell.argv.length && part.argv.every((arg, i) => arg === shell.argv[i]));
      const workspace = part ? wrappedEnv(part.env, part.argv.slice(0, index)).get("TF_WORKSPACE") : undefined;
      return { summary: `${program} ${verb}${operation} · ${match.target}${tail}`,
        scope: { workspace: (verb === "workspace" && rest[0] === "delete" ? rest[1] : workspace) || null, directory: match.target } };
    }
  }
}

function branch(ref: string): string {
  return ref.replace(/^refs\/heads\//, "");
}

function sharedBranches(facts: GitFacts | undefined): readonly string[] {
  return [...(facts?.defaultBranch ? [branch(facts.defaultBranch)] : ["main", "master"]), ...(facts?.protectedBranches ?? []).map(branch)];
}

function gitInvocation(args: readonly string[], cwd: string) {
  let index = 0;
  while (args[index]?.startsWith("-")) {
    const flag = args[index++];
    if (["-C", "-c", "--git-dir", "--work-tree", "--config-env", "--namespace"].includes(flag)) {
      if (flag === "-C" && args[index]) cwd = resolve(cwd, args[index]);
      index++;
    }
  }
  const [verb, ...tail] = args.slice(index);
  return { cwd, verb, tail };
}

export function gitCommitDirectories(source: string, cwd: string): ReadonlySet<string> {
  const directories = new Set<string>();
  for (const { forgeArgv: [exe, ...args], cwd: at } of shellParts(source, cwd)) {
    if (!exe || basename(exe) !== "git") continue;
    const invocation = gitInvocation(args, at);
    if (invocation.verb === "commit" && !invocation.cwd.includes("\0")) directories.add(invocation.cwd);
  }
  return directories;
}

function mergeEffect(program: string, args: readonly string[], cwd: string, context: MatchContext): Effect | undefined {
  if (program === "git") {
    const { verb, tail, cwd: checkout } = gitInvocation(args, cwd);
    if (verb === "merge" && !tail.some((arg) => ["--abort", "--quit"].includes(arg))) {
      const facts = context.resolveGit?.({ cwd: checkout });
      const target = facts?.currentBranch ? branch(facts.currentBranch) : "current branch";
      return { kind: sharedBranches(facts).includes(target) ? "merge" : "recorded", target };
    }
    if (verb === "push" && !tail.some((arg) => ["--dry-run", "-n"].includes(arg))) {
      const [remote, ...refs] = positionals(tail, ["--repo", "--receive-pack", "--exec", "--push-option", "-o"]);
      const repo = option(tail, "--repo") ?? remote;
      const facts = context.resolveGit?.({ cwd: checkout, remote: repo });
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
}

// Only literal, unwrapped command lines can use the own-PR exception.
function literalForgeTokens(source: string): string[] | undefined {
  const tokens = [...shellTokens(source.trim())];
  if (tokens.pop() !== "\n") return;
  if (!tokens.every(token => /^(?:[\w.\/:=,%@+\-]+|'[^']*'|"[^"\\$`]*")+$/.test(token))) return;
  return tokens;
}

export function literalForgeArgv(source: string): string[] | undefined {
  return literalForgeTokens(source)?.map(unquote);
}

export function literalDraftArgv(source: string): string[] | undefined {
  const tokens = literalForgeTokens(source);
  if (!tokens) return;
  for (const [index, token] of tokens.entries()) {
    // A quoted name or equals sign makes this a word, not a shell assignment.
    const prefix = assignment.exec(token)?.[0];
    if (!prefix) return tokens.slice(index).map(unquote);
    if (/^(?:PATH|BASH_ENV|ENV|(?:LD_|DYLD_)\w*)=$/.test(prefix)) return;
  }
}

function forgeEffect(adapter: ForgeAdapter, args: readonly string[], cwd: string, context: MatchContext): Effect | undefined {
  if (adapter.kind === "github" || adapter.kind === "gitlab") {
    const [group, verb] = positionals(args, ["-R", "--repo", "--hostname"]);
    const api = group === "api" ? args.slice(args.indexOf("api") + 1) : [];
    if (group?.includes("\0") || (group === "api"
      ? githubApiPath(api)?.includes("\0") || githubApiMethod(api).includes("\0")
      : ["pr", "mr", "issue", "release", "workflow", "auth"].includes(group) && verb?.includes("\0"))) {
      return { kind: "merge", target: `${adapter.program} (unresolved verb or endpoint)` };
    }
  }
  const result = adapter.classify(args);
  if (!result) return;
  const { kind, target, repository, selector, destination, forceHold } = result;
  if (kind === "draft") return { kind: "recorded", target };
  if (kind !== "merge") return { kind, target };
  const run = context.runForge;
  if (selector) {
    const query: ForgeLookup = { cwd, repository, selector };
    const facts = forceHold && adapter.id !== "github" ? undefined : adapter.id === "github" && context.resolvePrBase
      ? context.resolvePrBase(query) : run && adapter.enabled ? adapter.prBase?.(run, query) : undefined;
    const base = facts && branch(facts.base);
    const local = base ? context.resolveGit?.({ cwd, remote: repository }) : undefined;
    const branches = sharedBranches(facts?.defaultBranch ? { ...local, defaultBranch: facts.defaultBranch } : local);
    return { kind: context.holdForgeMerges || forceHold || !base || branches.includes(base) ? "merge" : "recorded", target,
      ...(base ? { destination: base } : {}), ...(adapter.id !== "github" || run
        ? { forge: { id: adapter.id, selector, ...(repository ? { repository } : {}) } } : {}) };
  }
  if (!destination || !repository) return { kind: "merge", target };
  const local = context.resolveGit?.({ cwd, remote: repository });
  const knownShared = sharedBranches(local).includes(destination);
  const lookup = context.resolveRepositoryDefault ?? (run && adapter.defaultBranch
    ? ({ cwd, repository }: { cwd: string; repository: string }) => adapter.enabled ? adapter.defaultBranch!(run, cwd, repository) : undefined
    : undefined);
  const remoteDefault = knownShared ? undefined : lookup?.({ cwd, repository });
  return { kind: knownShared || !!lookup && !remoteDefault || destination === remoteDefault ? "merge" : "recorded", target, destination };
}

const secretPath = /^(?:\.aws\/credentials$|\.config\/gcloud\/(?:application_default_credentials\.json|(?:access_tokens|credentials)\.db)$|\.azure\/(?:accessTokens\.json|msal_token_cache\.[^/]+)$|\.kube\/config$|\.git-credentials$|\.netrc$)/;
const fileReaders = new Set("cat head tail less more bat grep rg jq yq base64 xxd od sed awk cp wc strings cut".split(" "));

function knownSecret(path: string, cwd: string, context: MatchContext, forges: readonly ForgeAdapter[]): boolean {
  const home = context.home;
  const explicit = /^(?:~|\$HOME|\$\{HOME\})\//.exec(path);
  const full = explicit && home ? resolve(home, path.slice(explicit[0].length)) : resolve(cwd, path);
  const relative = home && full.startsWith(`${home}/`) ? full.slice(home.length + 1) : explicit ? path.slice(explicit[0].length) : "";
  if (relative.startsWith(".ssh/")) {
    if (relative.endsWith(".pub")) return false;
    const key = home ? context.isSshPrivateKey?.(full) : undefined;
    return key || (key === undefined && /^\.ssh\/id_[\w-]+$/.test(relative));
  }
  return secretPath.test(relative) || forges.some(forge => forge.credentialFiles?.includes(relative));
}

const isGuardedProgram = (program: string, forges: ReadonlyMap<string, ForgeAdapter>, policy?: GuardPolicy) =>
  Object.hasOwn(clusterCommands, program) || terraformPrograms.has(program) || fileWriters.has(program) || fileReaders.has(program)
  || ["git", "security", "perl", "mcporter", "mail", "mailx", "sendmail", "mutt"].includes(program) || forges.has(program)
  || policy?.sendCommands.some(rule => rule.prefix.split(" ")[0] === program);

function credentialEffect(part: Part, program: string, args: readonly string[], context: MatchContext, forges: readonly ForgeAdapter[]): Effect | undefined {
  const target = fileReaders.has(program) ? args.find((arg) => !arg.startsWith("-") && knownSecret(arg, part.cwd, context, forges)) : undefined;
  if (target) return { kind: "credential", target };
  if (program === "security" && /^find-(?:generic|internet)-password$/.test(args[0] ?? "") && args.some((arg) => /^-[^-]*[wg]/.test(arg))) {
    const split = args.flatMap((arg) => /^-[wg]+[sa]/.test(arg) ? [arg.slice(0, arg.search(/[sa]/)), `-${arg.slice(arg.search(/[sa]/))}`] : [arg]);
    return { kind: "credential", target: option(split, "-s", "-a") ?? "Keychain password" };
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
  const forges = forgeAdapters(context.policy?.profiles);
  const programs = new Map(forges.map(adapter => [adapter.program, adapter]));
  const cache = new Map<string, GitFacts | undefined>();
  const lookup = context.runForge, forgeCache = new Map<string, string | undefined>();
  const read: MatchContext = { ...context, runForge: lookup && ((program, cwd, args) => {
    const key = JSON.stringify([program, cwd, args]);
    if (!forgeCache.has(key)) forgeCache.set(key, lookup(program, cwd, args));
    return forgeCache.get(key);
  }), resolveGit: (query) => {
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
    const stdin = part.stdin.find((path) => knownSecret(path, part.cwd, context, forges));
    if (stdin) add({ kind: "credential", target: stdin });
    for (const [index, word] of part.argv.entries()) {
      const program = basename(word);
      if (program === "eval" && [...shellTokens(part.argv.slice(index + 1).join(" "))].some(word => programs.has(basename(unquote(word))))) {
        add({ kind: "merge", target: "forge command through eval" });
      }
      if (!isGuardedProgram(program, programs, context.policy)) continue;
      const adapter = programs.get(program);
      const argv = part.argv.slice(index), args = argv.slice(1);
      if (fileWriters.has(program) || ["sed", "perl"].includes(program) && args.some((arg) => arg.startsWith("-i"))) {
        refuseData(args.filter((arg) => !arg.startsWith("-")).map((arg) => arg.replace(/^of=/, "")));
      }
      if (Object.hasOwn(clusterCommands, program)) add(clusterEffect(program, args));
      else if (terraformPrograms.has(program)) {
        const env = wrappedEnv(part.env, part.argv.slice(0, index));
        add(terraformEffect({ ...part, argv, env }, program, args, context.cwd));
      }
      else if (adapter || !help(args)) {
        add(mergeEffect(program, args, part.cwd, read));
        add(credentialEffect(part, program, args, context, forges));
        if (adapter) add(forgeEffect(adapter, part.forgeArgv.slice(index + 1), part.cwd, read));
        const send = sendCommand(program, args, context.policy?.sendCommands, context.policy?.sendTools);
        if (send) add(source === context.ravenReplyCommand && send.kind === "send" ? { ...send, kind: "recorded" } : send);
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
  const target = sendToolTarget(toolName, input, context.policy?.sendTools);
  if (target) effect = { kind: "send", target };
  if (/^read$/i.test(toolName) && typeof input.path === "string" && knownSecret(input.path, context.cwd, context, forgeAdapters(context.policy?.profiles))) {
    effect = { kind: "credential", target: input.path };
  }
  return finish(effect ? [{ effect, invocation: call }] : []);
}
