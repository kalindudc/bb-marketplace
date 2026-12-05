import { flagsMatch, option, positionals } from "./argv.ts";
import type { ForgeEffect, ForgeLookup, ForgeShape, ForgeState, RunForge, RunForgeAsync } from "./forges.ts";

export function githubApiPath(args: readonly string[]): string | undefined {
  return positionals(args, ["-X", "--method", "-f", "-F", "--field", "--raw-field", "--input", "-H", "--header", "-q", "--jq", "-t", "--template"])[0];
}

export function githubApiMethod(args: readonly string[]): string {
  return option(args, "-X", "--method")?.toUpperCase()
    ?? (args.some((arg) => /^(?:-f|-F|--field|--raw-field|--input)/.test(arg)) ? "POST" : "GET");
}

export function githubApiField(args: readonly string[], name: string): string | undefined {
  const flags = ["-f", "-F", "--field", "--raw-field"];
  if (option(args, "--input") !== undefined) return;
  let value: string | undefined;
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    for (const flag of flags) {
      const arg = args[i];
      const field = arg === flag ? args[++i] : arg.startsWith(`${flag}=`) ? arg.slice(flag.length + 1)
        : /^-[fF]$/.test(flag) && arg.startsWith(flag) ? arg.slice(flag.length) : undefined;
      if (field?.startsWith(`${name}=`)) value = field.slice(name.length + 1);
      if (field !== undefined || arg === flag) break;
    }
  }
  return value;
}

export function githubPrSelector(args: readonly string[], ...extra: string[]): string {
  return positionals(args, ["-R", "--repo", "-b", "--body", "-F", "--body-file", "--add-reviewer", "--remove-reviewer",
    "--match-head-commit", "--subject", "-t", "--title", "--author-email", ...extra])[0]
    ?? "current pull request";
}

export function githubTarget(repository: string | undefined, selector: string): string {
  return repository && !selector.startsWith("https://") ? `${repository}#${selector}` : selector;
}

function reviewersIn(args: readonly string[]): string[] {
  const reviewers: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--add-reviewer") reviewers.push(...args[++i].split(","));
    else if (arg.startsWith("--add-reviewer=")) reviewers.push(...arg.slice("--add-reviewer=".length).split(","));
    else if (["-R", "--repo"].includes(arg)) i++;
  }
  return reviewers;
}

const mergeFlags = new Set(["--squash", "--merge", "--rebase", "--delete-branch"]);
const repoPattern = /^(?:[\w.-]+\/)?[\w.-]+\/[\w.-]+$/;
export const githubRefs = { path: "/pull/", separator: "#", nouns: ["PR", "pull request"], defaultHost: "github.com" } as const;
const branch = (ref: string) => ref.replace(/^refs\/heads\//, "");
function decodeRef(ref: string) {
  try { return decodeURIComponent(ref); } catch { return; }
}

export function githubSend(args: readonly string[]): string | undefined {
  const [group, action] = positionals(args, ["-R", "--repo"]);
  if ((group === "pr" || group === "issue") && (
    action === "comment" && !args.includes("--delete-last")
    || ["close", "reopen"].includes(action) && option(args, "--comment", "-c") !== undefined
    || group === "pr" && (["review", "ready"].includes(action) && !args.includes("--undo")
      || ["edit", "create"].includes(action) && option(args, "--add-reviewer", "--reviewer", "-r") !== undefined)
  )) {
    const subargs = args.slice(args.indexOf(action) + 1);
    const valueFlags = ["close", "reopen"].includes(action) ? ["-c", "--comment"] : [];
    return githubTarget(option(args, "-R", "--repo"), githubPrSelector(subargs, ...valueFlags));
  }
  if (group === "api") {
    const apiArgs = args.slice(args.indexOf("api") + 1);
    if (!["POST", "PATCH", "PUT"].includes(githubApiMethod(apiArgs))) return;
    const endpoint = githubApiPath(apiArgs);
    const reply = /^\/?repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/comments\/\d+\/replies(?:\?|$)/.exec(endpoint ?? "");
    if (reply) return `${reply[1]}#${reply[2]}`;
    const match = /^\/?repos\/([^/]+\/[^/]+)\/(?:issues\/([^/]+)\/comments|pulls\/([^/]+)\/(?:reviews|comments|requested_reviewers))(?:\/[^/?]+)?(?:\?|$)/.exec(endpoint ?? "");
    if (match) return `${match[1]}#${match[2] ?? match[3]}`;
    const comment = /^\/?repos\/([^/]+\/[^/]+)\/(?:issues|pulls)\/comments\/([^/?]+)(?:\?|$)/.exec(endpoint ?? "");
    if (comment) return `${comment[1]} comment ${comment[2]}`;
    if (endpoint === "graphql" && args.some((arg) => /\bmutation\b[\s\S]*\b(?:addComment|updateIssueComment|addPullRequestReview|submitPullRequestReview|addPullRequestReviewComment|addPullRequestReviewThreadReply|resolveReviewThread|requestReviews|markPullRequestReadyForReview)\b/.test(arg))) return "GitHub GraphQL";
  }

}

export function githubMerge(args: readonly string[]): ForgeEffect | undefined {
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
    return { kind: "merge", target: githubTarget(repo, selector), repository: repo, selector,
      forceHold: args.some((arg) => arg === "--admin" || arg === "--admin=true") };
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
    return { kind: "merge", target: `${repo}:${destination || path}`, repository: repo, destination };
  }
}

export function githubShape(argv: readonly string[]): ForgeShape | undefined {
  const [group, verb, ...tail] = argv;
  if (group !== "pr") return;
  const repoFlags = ["-R", "--repo"];
  if (verb === "merge" && flagsMatch(tail.filter((arg) => !mergeFlags.has(arg)), repoFlags)) return { name: "merge" };
  if (verb === "edit" && flagsMatch(tail, [...repoFlags, "--add-reviewer"])) {
    const reviewers = reviewersIn(tail);
    if (reviewers.length && reviewers.every((login) => /^@?[\w-]+(?:\/[\w-]+)?$/.test(login))) return { name: "review-request", reviewers };
  }
  if (verb === "ready" && flagsMatch(tail, repoFlags)) return { name: "ready" };
  if (verb === "comment" && flagsMatch(tail, [...repoFlags, "-b", "--body"])) {
    const body = option(tail, "-b", "--body");
    return body?.trim() ? { name: "comment", body } : undefined;
  }
  if (verb === "review") {
    const modes = tail.filter((arg) => ["--comment", "--approve", "--request-changes"].includes(arg));
    const rest = tail.filter((arg) => !modes.includes(arg));
    const body = option(rest, "-b", "--body");
    if (modes.length === 1 && modes[0] === "--comment" && body?.trim() && flagsMatch(rest, [...repoFlags, "-b", "--body"])) {
      return { name: "review", body };
    }
  }
}

export function githubDefault(run: RunForge, cwd: string, repository: string) {
  if (repoPattern.test(repository) && !repository.startsWith("-")) {
    return run("gh", cwd, ["repo", "view", repository, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"]) || undefined;
  }
}

function viewArgs({ repository, selector }: ForgeLookup, fields: string) {
  if (selector.startsWith("-") || /[$`]/.test(selector) || repository && !repoPattern.test(repository)) return;
  const args = ["pr", "view", ...(selector === "current pull request" ? [] : [selector]), "--json", fields];
  if (repository) args.push("--repo", repository);
  return args;
}

function parseView(result?: string) {
  try { return result ? JSON.parse(result) : undefined; } catch { return; }
}

export function githubBase(run: RunForge, query: ForgeLookup) {
  const args = viewArgs(query, "baseRefName,url");
  const view = args && parseView(run("gh", query.cwd, args));
  if (typeof view?.baseRefName !== "string" || !view.baseRefName || typeof view.url !== "string") return;
  try {
    const { hostname, pathname } = new URL(view.url);
    const repo = /^\/([\w.-]+\/[\w.-]+)\/pull\/\d+\/?$/.exec(pathname)?.[1];
    if (!repo) return;
    const defaultBranch = githubDefault(run, query.cwd, hostname === "github.com" ? repo : `${hostname}/${repo}`);
    if (defaultBranch) return { base: view.baseRefName, defaultBranch };
  } catch { /* an unresolved base keeps the merge held */ }
}

export async function githubState(run: RunForgeAsync, query: ForgeLookup): Promise<ForgeState | undefined> {
  const args = viewArgs(query, "state,isDraft,headRefOid");
  const row = args && parseView(await run("gh", query.cwd, args));
  const state = row?.state === "OPEN" ? row.isDraft ? "draft" : "open"
    : row?.state === "CLOSED" ? "closed" : row?.state === "MERGED" ? "merged" : undefined;
  if (state) return { state, head: row.headRefOid };
}
