import { booleanFlag, flagsMatch, option, positionals } from "./argv.ts";
import type { ForgeAdapter, ForgeEffect, ForgeLookup, ForgeShape, ForgeState, RunForge, RunForgeAsync } from "./forges.ts";
import { checkState, deployState, forgeDigest, forgeOid, forgeRepository, forgeTime, normalizeDeploy, snapshot, type ForgeDeploy, type ForgeEvent } from "./forge-events.ts";
import { byRepository, eventsFor, foundChange } from "./forge-observations.ts";

export function githubApiPath(args: readonly string[]): string | undefined {
  return positionals(args, ["-X", "--method", "-f", "-F", "--field", "--raw-field", "--input", "-H", "--header", "-q", "--jq", "-t", "--template", "--hostname"])[0];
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

export function graphqlEffect(args: readonly string[], target: string): ForgeEffect | undefined {
  const query = githubApiField(args, "query");
  if (!query?.trim() || query.startsWith("@") || query.includes("\0")) return { kind: "merge", target };
  if (!/\bmutation\b/.test(query)) return;
  const merges = /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch|createCommitOnBranch|updateRef|updateRefs|mergeRequestAccept)\b/;
  return { kind: merges.test(query) ? "merge" : "send", target };
}

export function githubDraft(args: readonly string[]) {
  return booleanFlag(args, ["--draft"], ["-R", "--repo", "--hostname", "-a", "--assignee", "-B", "--base",
    "-b", "--body", "-F", "--body-file", "-H", "--head", "-l", "--label", "-m", "--milestone", "-p", "--project",
    "-r", "--reviewer", "-T", "--template", "-t", "--title"]);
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
  if (group === "workflow" && action === "run" || group === "release" && action === "create") {
    return `GitHub ${group} ${action}`;
  }
  if ((group === "pr" || group === "issue") && (
    action === "comment" && !args.includes("--delete-last")
    || ["close", "reopen"].includes(action) && option(args, "--comment", "-c") !== undefined
    || group === "pr" && (["review", "ready"].includes(action) && !args.includes("--undo")
      || ["edit", "create"].includes(action) && option(args, "--add-reviewer", "--reviewer", "-r") !== undefined)
    || action === "create" && (group === "issue" || !githubDraft(args))
  )) {
    const subargs = args.slice(args.indexOf(action) + 1);
    const valueFlags = ["close", "reopen"].includes(action) ? ["-c", "--comment"] : [];
    return githubTarget(option(args, "-R", "--repo"), githubPrSelector(subargs, ...valueFlags));
  }
  if (group === "api") {
    const apiArgs = args.slice(args.indexOf("api") + 1);
    const endpoint = githubApiPath(apiArgs);
    if (endpoint?.replace(/^\//, "").split("?")[0] === "graphql") {
      return graphqlEffect(apiArgs, "GitHub GraphQL")?.kind === "send" ? "GitHub GraphQL" : undefined;
    }
    if (!["POST", "PATCH", "PUT"].includes(githubApiMethod(apiArgs))) return;
    const dispatch = /^\/?repos\/([^/]+\/[^/]+)\/(?:dispatches|actions\/workflows\/[^/]+\/dispatches)(?:\?|$)/.exec(endpoint ?? "");
    if (dispatch) return dispatch[1];
    const reply = /^\/?repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/comments\/\d+\/replies(?:\?|$)/.exec(endpoint ?? "");
    if (reply) return `${reply[1]}#${reply[2]}`;
    const match = /^\/?repos\/([^/]+\/[^/]+)\/(?:issues\/([^/]+)\/comments|pulls\/([^/]+)\/(?:reviews\/\d+\/events|reviews|comments|requested_reviewers))(?:\/[^/?]+)?(?:\?|$)/.exec(endpoint ?? "");
    if (match) return `${match[1]}#${match[2] ?? match[3]}`;
    const comment = /^\/?repos\/([^/]+\/[^/]+)\/(?:issues|pulls)\/comments\/([^/?]+)(?:\?|$)/.exec(endpoint ?? "");
    if (comment) return `${comment[1]} comment ${comment[2]}`;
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
      forceHold: args.some((arg) => /^--(?:admin|auto)(?:=true)?$/.test(arg)) };
  }
  if (endpoint === "graphql") {
    const effect = graphqlEffect(apiArgs, "GitHub GraphQL");
    return effect?.kind === "merge" ? effect : undefined;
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

const prFields = `url state isDraft headRefOid updatedAt closedAt mergedAt mergeCommit { oid } mergeable reviewDecision
  reviews(last: 100) { nodes { id author { login } state body url submittedAt } }
  comments(last: 100) { nodes { id author { login } body url updatedAt createdAt } }
  reviewThreads(last: 50) { nodes { id isResolved comments(last: 25) { nodes { id databaseId author { login } body url updatedAt createdAt } } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { pageInfo { hasNextPage } nodes {
    ... on CheckRun { id name status conclusion startedAt completedAt detailsUrl }
    ... on StatusContext { id context state createdAt targetUrl }
  } } } } } }
  mergeQueueEntry { id state enqueuedAt }`;

export const githubWatch: NonNullable<ForgeAdapter["watch"]> = async (run, { cwd, changes, textBytes, readViewer }) => {
  const events: ForgeEvent[] = [];
  let viewer: string | undefined;
  for (const group of byRepository(changes, githubRefs.path)) {
    const { host, path } = group[0], [owner, repo, ...nested] = path.split("/");
    if (nested.length) throw new Error("A GitHub repository needs an owner and name.");
    for (let i = 0; i < group.length; i += 50) {
      const batch = group.slice(i, i + 50);
      const query = `query { ${readViewer ? "viewer { login } " : ""}repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) { ${batch.map(ref =>
        `p${ref.selector}: pullRequest(number: ${ref.selector}) { ${prFields} }`).join("\n")} } }`;
      const wire = parseView(await run("gh", cwd, ["api", "graphql", "--hostname", host, "-f", `query=${query}`]));
      if (wire?.errors?.length || !wire?.data?.repository) throw new Error("GitHub did not return the requested changes.");
      if (readViewer && typeof wire.data.viewer?.login === "string") viewer = wire.data.viewer.login;
      for (const ref of batch) {
        const row = wire.data.repository[`p${ref.selector}`];
        if (!row || row.url?.toLowerCase() !== ref.change.toLowerCase()) throw new Error("GitHub did not return a watched change.");
        const head = row.headRefOid;
        const add = eventsFor(ref.change, head, forgeTime(row.updatedAt), textBytes);
        const state = row.state === "OPEN" && row.isDraft ? "draft" : row.state?.toLowerCase();
        add.add("state", [head, row.mergeCommit?.oid], { state, mergeCommit: row.mergeCommit?.oid,
          at: forgeTime(row.mergedAt, row.closedAt, row.updatedAt) });
        const decision = row.reviewDecision?.toLowerCase().replaceAll("_", "-");
        add.add("merge-state", head, { state: (row.mergeable ?? "UNKNOWN").toLowerCase(), decision });
        for (const review of row.reviews?.nodes ?? []) {
          if (!review?.id) continue;
          add.add("review", review.id, { state: review.state?.toLowerCase().replaceAll("_", "-"), actor: review.author?.login,
            text: review.body, url: review.url, at: forgeTime(review.submittedAt, row.updatedAt) });
        }
        const comment = (note: any, thread?: string) => {
          if (!note?.id) return;
          add.add("comment", [note.id, note.updatedAt], { thread, comment: note.databaseId ? String(note.databaseId) : undefined,
            actor: note.author?.login, text: note.body, url: note.url, at: forgeTime(note.updatedAt, note.createdAt, row.updatedAt) });
        };
        for (const note of row.comments?.nodes ?? []) comment(note);
        for (const thread of row.reviewThreads?.nodes ?? []) {
          if (!thread?.id) continue;
          const notes = thread.comments?.nodes ?? [];
          add.add("thread", thread.id, { thread: thread.id, state: thread.isResolved ? "resolved" : "opened",
            actor: notes[0]?.author?.login, at: forgeTime(notes[0]?.createdAt, row.updatedAt) });
          for (const note of notes) comment(note, thread.id);
        }
        const rollup = row.commits?.nodes?.[0]?.commit?.statusCheckRollup;
        for (const check of rollup?.contexts?.nodes ?? []) {
          if (!check?.id) continue;
          add.add("check", [head, check.id], { state: checkState(check.state ?? check.status, check.conclusion),
            check: check.name ?? check.context, url: check.detailsUrl ?? check.targetUrl ?? undefined,
            at: forgeTime(check.completedAt, check.startedAt, check.createdAt, row.updatedAt) });
        }
        add.rollup(rollup?.state !== "SUCCESS" || rollup?.contexts?.pageInfo?.hasNextPage === true);
        const queue = row.mergeQueueEntry;
        if (queue?.id) add.add("queue", queue.id, { state: queue.state === "LOCKED" ? "merging" : queue.state === "UNMERGEABLE" ? "failed" : "queued",
          at: forgeTime(queue.enqueuedAt, row.updatedAt) });
        events.push(...add.events);
      }
    }
  }
  return { ...snapshot(events), ...(viewer && { viewer }) };
};

export const githubDeploys: NonNullable<ForgeAdapter["deploys"]> = async (run, { cwd, commits, textBytes, byRepository, githubWindow }) => {
  const events: ForgeDeploy[] = [];
  const requests = byRepository ? [...new Map(commits.map(commit => [commit.repository, commit])).values()] : commits;
  for (const commit of requests) {
    const { host, path } = forgeRepository(commit.repository, githubRefs.defaultHost);
    if (path.split("/").length !== 2) throw new Error("A GitHub repository needs an owner and name.");
    const api = async (path: string) => {
      const result = parseView(await run("gh", cwd, ["api", "--hostname", host, path]));
      if (!Array.isArray(result)) throw new Error("GitHub did not return deployment data.");
      return result;
    };
    const filter = byRepository ? "" : `sha=${encodeURIComponent(commit.sha)}&`;
    const rows = (await api(`repos/${path}/deployments?${filter}per_page=100`)).reverse().filter(row =>
      Number.isSafeInteger(row?.id) && (byRepository
        ? !githubWindow || Date.parse(forgeTime(row.created_at)) >= githubWindow.since
        : row.sha === commit.sha));
    const known = githubWindow?.known(commit.repository, rows.map(row => row.id));
    for (const row of rows) {
      const recorded = known?.get(row.id);
      if (recorded) {
        events.push(...recorded);
        continue;
      }
      const statuses = await api(`repos/${path}/deployments/${row.id}/statuses?per_page=100`);
      for (const status of statuses.reverse()) {
        const event = normalizeDeploy({ v: 1, id: forgeDigest("deployment", host, path, row.id, status?.id), sourceId: row.id,
          sha: row.sha, environment: status?.environment || row.environment, state: deployState(status?.state),
          change: byRepository ? undefined : commit.change, url: status?.environment_url || status?.log_url || undefined,
          at: new Date(forgeTime(status?.created_at, row.created_at)).toISOString() }, textBytes);
        if (event) events.push(event);
      }
      if (!statuses.length) {
        const event = normalizeDeploy({ v: 1, id: forgeDigest("deployment", host, path, row.id), sourceId: row.id, sha: row.sha,
          environment: row.environment, state: "pending", change: byRepository ? undefined : commit.change, at: new Date(forgeTime(row.created_at)).toISOString() }, textBytes);
        if (event) events.push(event);
      }
    }
  }
  return snapshot(events);
};

export const githubCompare: NonNullable<ForgeAdapter["compare"]> = async (run, { cwd, repository, before, sha, needed }) => {
  const { host, path } = forgeRepository(repository, githubRefs.defaultHost);
  if (path.split("/").length !== 2) throw new Error("A GitHub repository needs an owner and name.");
  if (!forgeOid.test(before) || !forgeOid.test(sha)) throw new Error("Use full deployment commit IDs.");
  const found = new Set<string>();
  for (let page = 1, seen = 0; found.size < needed.size; page++) {
    const row = parseView(await run("gh", cwd, ["api", "--hostname", host, `repos/${path}/compare/${before}...${sha}?page=${page}`]));
    if (row?.status === "identical" || row?.status === "behind" || row?.status === "diverged") break;
    if (row?.status !== "ahead" || !Number.isSafeInteger(row.total_commits) || !Array.isArray(row.commits)) {
      throw new Error("GitHub did not return a usable deployment comparison.");
    }
    for (const commit of row.commits) {
      const oid = typeof commit?.sha === "string" && commit.sha.toLowerCase();
      if (oid && needed.has(oid)) found.add(oid);
    }
    seen += row.commits.length;
    if (!row.commits.length || seen >= row.total_commits) break;
  }
  return found;
};

export const githubFind: NonNullable<ForgeAdapter["find"]> = async (run, { cwd, repository, head }) => {
  const repo = forgeRepository(repository, githubRefs.defaultHost);
  const rows = parseView(await run("gh", cwd, ["pr", "list", "--repo", `${repo.host}/${repo.path}`, "--state", "open",
    `--head=${head}`, "--json", "url,headRefName,isCrossRepository"]));
  if (!Array.isArray(rows)) throw new Error("GitHub did not return a list of changes.");
  const matches = rows.filter(row => row?.headRefName === head && row.isCrossRepository === false);
  if (matches.length === 1) return foundChange(matches[0].url, githubRefs.path, repo);
};
