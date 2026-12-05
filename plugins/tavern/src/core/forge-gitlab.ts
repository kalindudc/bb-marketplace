import { booleanFlag, flagsMatch, option, positionals } from "./argv.ts";
import { githubApiField, githubApiMethod, githubApiPath, graphqlEffect } from "./forge-github.ts";
import { probe, targetOf, type ForgeAdapter, type ForgeLookup, type RunForgeAsync } from "./forges.ts";
import { checkState, deployState, forgeDigest, forgeOid, forgeRepository, forgeTime, normalizeDeploy, snapshot, type ForgeDeploy, type ForgeEvent } from "./forge-events.ts";
import { byRepository, eventsFor, foundChange } from "./forge-observations.ts";

const repoFlags = ["-R", "--repo"];
const bodyFlags = ["-m", "--message"];
const refs = { path: "/-/merge_requests/", separator: "!", nouns: ["MR", "merge request"], defaultHost: "gitlab.com" };
const project = /^[\w.-]+(?:\/[\w.-]+)+$/;
const viewArgs = ({ repository, selector }: ForgeLookup) => {
  if (selector.startsWith("-") || /[$`]/.test(selector)) return;
  if (selector.startsWith("https://")) {
    try {
      const url = new URL(selector);
      const match = /^\/(.+)\/-\/merge_requests\/(\d+)$/.exec(url.pathname);
      if (!match || !project.test(match[1]) || url.username || url.password || url.search || url.hash || repository) return;
      repository = url.origin + "/" + match[1];
      selector = match[2];
    } catch { return; }
  }
  if (repository && !project.test(repository.replace(/^https:\/\//, ""))) return;
  return ["mr", "view", ...(selector === "current merge request" ? [] : [selector]),
    "-F", "json", ...(repository ? ["--repo", repository] : [])];
};
function parseView(result?: string) {
  try { return result ? JSON.parse(result) : undefined; } catch { return; }
}

export const gitlab: ForgeAdapter = {
  id: "gitlab", kind: "gitlab", enabled: true, program: "glab", refs, credentialFiles: [".config/glab-cli/config.yml"],
  classify(args) {
    const [group, verb] = positionals(args, [...repoFlags, "--hostname"]);
    if (group === "auth" && verb === "status" && args.some(arg => /^(?:--show-token(?:=true)?|-t)$/.test(arg))) {
      return { kind: "credential", target: option(args, "--hostname") ?? "GitLab authentication token" };
    }
    if (group === "api") {
      const api = args.slice(args.indexOf("api") + 1);
      const endpoint = githubApiPath(api) ?? "";
      if (/^\/?graphql(?:\?|$)/.test(endpoint)) return graphqlEffect(api, "GitLab GraphQL");
      const method = githubApiMethod(api);
      const write = /(?:^|\/)projects\/([^/]+)\/repository\/(commits(?:\/[^/?]+\/(?:cherry_pick|revert))?|files\/[^?]+|branches(?:\/[^?]+)?)(?:\?|$)/.exec(endpoint);
      if (write && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        let repository = write[1];
        try { repository = decodeURIComponent(repository); } catch { /* the target remains opaque */ }
        const ref = githubApiField(api, "branch");
        const destination = ref && !/[\0$`{}]/.test(ref) ? ref.replace(/^refs\/heads\//, "") : undefined;
        return { kind: "merge", target: `${repository}:${destination ?? write[2]}`, repository, destination };
      }
      if (!["POST", "PUT", "PATCH"].includes(method)) return;
      const route = /(?:^|\/)projects\/([^/]+)\/(merge_requests|issues)\/(\d+)\/(merge|notes|discussions|approve|unapprove)(?:\/|\?|$)/.exec(githubApiPath(api) ?? "");
      if (route) {
        let repository = route[1];
        try { repository = decodeURIComponent(repository); } catch { /* the target remains opaque */ }
        const selector = route[3];
        return { kind: route[4] === "merge" ? "merge" : "send", repository, selector,
          target: targetOf(repository, selector, refs), forceHold: true };
      }
      if (/(?:^|\/)projects\/[^/]+\/merge_requests\/\d+(?:\?|$)/.test(githubApiPath(api) ?? "")) {
        return { kind: "send", target: githubApiPath(api)! };
      }
      return;
    }
    let tail = args.slice(args.indexOf(verb) + 1);
    const repository = option(args, ...repoFlags);
    if (group === "mr" && ["note", "comment"].includes(verb)) {
      if (tail[0] === "list") return;
      if (["create", "update", "resolve", "reopen", "delete", "draft"].includes(tail[0])) tail = tail.slice(1);
    }
    const selector = positionals(tail, [...repoFlags, ...bodyFlags, "--reviewer", "--reviewers", "--assignee",
      "--title", "-t", "--description", "-d", "--label", "--milestone"])[0] ?? "current merge request";
    const target = targetOf(repository, selector, refs);
    if (group === "mr" && verb === "merge") return { kind: "merge", target, selector, repository };
    if (group === "mr" && (["note", "comment", "approve", "revoke"].includes(verb)
        || ["update", "create"].includes(verb) && (args.some(arg => arg === "--ready" || verb === "update" && arg === "-r")
          || option(tail, "--reviewer", "--reviewers") !== undefined))
      || group === "issue" && ["note", "comment"].includes(verb)) return { kind: "send", target };
    if (group === "mr" && verb === "create") return booleanFlag(args, ["--draft", "--wip"],
      [...repoFlags, "--hostname", "--title", "-t", "--description", "-d", "--source-branch", "-s", "--target-branch", "-b",
        "--label", "-l", "--assignee", "-a", "--reviewer", "--reviewers", "--milestone", "--target-project", "--template"])
      ? { kind: "draft", target: "draft merge request" } : { kind: "send", target };
  },
  capabilities: ["watch", "reply", "resolve", "rereview", "merge", "deploys"],
  recipes: [
    { capability: "reply", argv: ["glab", "api", "--hostname", "{host}", "-X", "POST", "projects/{project}/merge_requests/{number}/discussions/{thread}/notes", "-f", "body={body}"] },
    { capability: "resolve", argv: ["glab", "api", "--hostname", "{host}", "-X", "PUT", "projects/{project}/merge_requests/{number}/discussions/{thread}", "-F", "resolved=true"] },
    { capability: "rereview", argv: ["glab", "mr", "update", "{number}", "--repo", "{repositoryUrl}", "--reviewer", "{reviewer}"] },
    { capability: "merge", argv: ["glab", "mr", "merge", "{number}", "--repo", "{repositoryUrl}"] },
  ],
  watch: gitlabWatch, deploys: gitlabDeploys, compare: gitlabCompare, find: gitlabFind,
  consentShape(args) {
    const [group, verb, ...rest] = args;
    const tail = ["note", "comment"].includes(verb) && rest[0] === "create" ? rest.slice(1) : rest;
    if (group !== "mr") return;
    if (verb === "merge" && flagsMatch(tail, repoFlags)) return { name: "merge" };
    if (["note", "comment"].includes(verb) && flagsMatch(tail, [...repoFlags, ...bodyFlags])) {
      const body = option(tail, ...bodyFlags);
      if (body?.trim()) return { name: "comment", body };
    }
    if (verb === "update" && flagsMatch(tail, [...repoFlags, "--reviewer"])) {
      const reviewers = tail.flatMap((arg, i) => arg === "--reviewer" ? tail[i + 1].split(",")
        : arg.startsWith("--reviewer=") ? arg.slice("--reviewer=".length).split(",") : []);
      if (reviewers.length && reviewers.every(login => /^@?[\w][\w.-]*$/.test(login))) return { name: "review-request", reviewers };
    }
    const ready = (arg: string) => arg === "--ready" || arg === "-r";
    if (verb === "update" && tail.filter(ready).length === 1
      && flagsMatch(tail.filter(arg => !ready(arg)), repoFlags)) return { name: "ready" };
  },
  defaultBranch(run, cwd, repository) {
    if (!project.test(repository.replace(/^https:\/\//, "")) || repository.startsWith("-")) return;
    const result = run("glab", cwd, ["repo", "view", repository, "-F", "json"]);
    try {
      const name = result && JSON.parse(result).default_branch;
      if (typeof name === "string" && name) return name;
    } catch { return; }
  },
  prBase(run, query) {
    const args = viewArgs(query);
    const row = args && parseView(run("glab", query.cwd, args));
    if (typeof row?.target_branch !== "string" || !row.target_branch || typeof row.web_url !== "string") return;
    try {
      const url = new URL(row.web_url), repository = url.pathname.split(refs.path)[0].slice(1);
      if (url.protocol !== "https:" || !url.pathname.includes(refs.path)) return;
      const defaultBranch = this.defaultBranch?.(run, query.cwd, url.hostname === refs.defaultHost ? repository : `${url.origin}/${repository}`);
      if (defaultBranch) return { base: row.target_branch, defaultBranch };
    } catch { return; }
  },
  async state(run, query) {
    const args = viewArgs(query);
    const row = args && parseView(await run("glab", query.cwd, args));
    const state = row?.state === "opened" ? row.draft || row.work_in_progress ? "draft" : "open"
      : row?.state === "closed" ? "closed" : row?.state === "merged" ? "merged" : undefined;
    if (state) return { state, head: row.sha ?? row.diff_refs?.head_sha };
  },
  openDraft(run, q) {
    return run("glab", q.cwd, ["mr", "create", "--draft", "--repo", q.remote, "--source-branch", q.head,
      "--target-branch", q.base, "--title", q.title, "--description", q.body, "--yes"]);
  },
  probe: (run, cwd) => probe(run, cwd, "glab", [refs.defaultHost]),
};

const readApi = (run: RunForgeAsync, cwd: string, host: string) => async (path: string) =>
  parseView(await run("glab", cwd, ["api", "--hostname", host, path]));
function requiredArray(value: unknown, resource: string): any[] {
  if (!Array.isArray(value)) throw new Error(`GitLab did not return ${resource}.`);
  return value;
}
async function gitlabWatch(...[run, { cwd, changes, textBytes, readViewer }]: Parameters<NonNullable<ForgeAdapter["watch"]>>) {
  const events: ForgeEvent[] = [];
  let viewer: string | undefined;
  for (const group of byRepository(changes, refs.path)) {
    if (readViewer) {
      const user = await readApi(run, cwd, group[0].host)("user");
      if (typeof user?.username === "string") viewer = user.username;
    }
    for (const ref of group) {
      const api = readApi(run, cwd, ref.host), project = `projects/${encodeURIComponent(ref.path)}`;
      const mr = `${project}/merge_requests/${ref.selector}`;
      const row = await api(mr);
      if (row?.web_url?.toLowerCase() !== ref.change.toLowerCase()) throw new Error("GitLab did not return a watched change.");
      const head = row.sha ?? row.diff_refs?.head_sha, pipeline = row.head_pipeline;
      const [discussionRows, approval, rules, jobRows, train] = await Promise.all([
        api(`${mr}/discussions?per_page=100`), api(`${mr}/approvals`), api(`${mr}/approval_state`),
        pipeline?.id && pipeline.sha === head ? api(`${project}/pipelines/${pipeline.id}/jobs?per_page=100`) : undefined,
        api(`${project}/merge_trains/merge_requests/${ref.selector}`),
      ]);
      const add = eventsFor(ref.change, head, forgeTime(row.updated_at), textBytes);
      const state = row.state === "opened" ? row.draft || row.work_in_progress ? "draft" : "open" : row.state;
      add.add("state", [head, row.merge_commit_sha ?? row.squash_commit_sha], { state,
        mergeCommit: row.merge_commit_sha ?? row.squash_commit_sha ?? undefined, at: forgeTime(row.merged_at, row.closed_at, row.updated_at) });
      const status = row.detailed_merge_status ?? row.merge_status;
      const mergeable = ["mergeable", "can_be_merged"].includes(status) ? "mergeable"
        : row.has_conflicts === true || status === "conflict" ? "conflicting" : "unknown";
      const approved = approval?.approved === true || Array.isArray(rules?.rules) && rules.rules.length > 0 && rules.rules.every((rule: any) => rule.approved === true);
      const decision = approved ? "approved" : status === "requested_changes" ? "changes-requested"
        : status === "not_approved" || approval?.approved === false ? "review-required" : undefined;
      add.add("merge-state", head, { state: mergeable, decision });
      for (const review of approval?.approved_by ?? []) {
        if (review?.user?.id) add.add("review", [head, review.user.id], { state: "approved", actor: review.user.username,
          at: forgeTime(review.approved_at, row.updated_at) });
      }
      if (status === "requested_changes") add.add("review", [head, status], { state: "changes-requested" });
      for (const discussion of requiredArray(discussionRows, "discussions")) {
        if (!discussion?.id) continue;
        const notes = requiredArray(discussion.notes, "discussion notes").filter(note => !note?.system);
        const note = notes.find(note => note?.resolvable);
        if (!discussion.individual_note && note) add.add("thread", discussion.id, { thread: discussion.id,
          state: note.resolved ? "resolved" : note.resolved_by ? "reopened" : "opened", actor: note.author?.username,
          at: forgeTime(note.resolved_at, note.created_at, row.updated_at) });
        for (const entry of notes) {
          if (!entry?.id) continue;
          add.add("comment", [entry.id, entry.updated_at], { comment: String(entry.id), thread: discussion.individual_note ? undefined : discussion.id,
            actor: entry.author?.username, text: entry.body, at: forgeTime(entry.updated_at, entry.created_at, row.updated_at) });
        }
      }
      if (pipeline?.id && pipeline.sha === head) {
        const jobs = requiredArray(jobRows, "head pipeline jobs");
        for (const job of jobs) {
          if (!job?.id) continue;
          add.add("check", [head, job.id], { state: checkState(job.status), check: job.name, url: job.web_url,
            at: forgeTime(job.finished_at, job.started_at, job.created_at, row.updated_at) });
        }
        add.rollup(jobs.length === 100 || pipeline.status !== "success");
      }
      if (train?.id) {
        const state = ({ idle: "queued", stale: "queued", fresh: "queued", merging: "merging", merged: "removed",
          complete: "removed", skip: "removed", failed: "failed" } as Record<string, string>)[train.status];
        add.add("queue", train.id, { state, at: forgeTime(train.updated_at, train.created_at, row.updated_at) });
      }
      events.push(...add.events);
    }
  }
  return { ...snapshot(events), ...(viewer && { viewer }) };
}

async function gitlabDeploys(...[run, { cwd, commits, textBytes, byRepository }]: Parameters<NonNullable<ForgeAdapter["deploys"]>>) {
  const events: ForgeDeploy[] = [];
  const requests = byRepository ? [...new Map(commits.map(commit => [commit.repository, commit])).values()] : commits;
  for (const commit of requests) {
    const repo = forgeRepository(commit.repository, refs.defaultHost);
    const api = readApi(run, cwd, repo.host);
    const filter = byRepository ? "" : `sha=${encodeURIComponent(commit.sha)}&`;
    const rows = requiredArray(await api(`projects/${encodeURIComponent(repo.path)}/deployments?${filter}order_by=id&sort=desc&per_page=100`), "deployments");
    for (const row of rows.reverse()) {
      if (!row?.id || (!byRepository && row.sha !== commit.sha)) continue;
      const event = normalizeDeploy({ v: 1, id: forgeDigest("deployment", repo.url, row.id, row.status), sha: row.sha,
        environment: row.environment?.name, state: deployState(row.status), change: byRepository ? undefined : commit.change,
        url: row.deployable?.web_url ?? undefined, at: forgeTime(row.updated_at, row.created_at) }, textBytes);
      if (event) events.push(event);
    }
  }
  return snapshot(events);
}

async function gitlabCompare(...[run, { cwd, repository, before, sha, needed }]: Parameters<NonNullable<ForgeAdapter["compare"]>>) {
  const { path, host } = forgeRepository(repository, refs.defaultHost);
  if (!forgeOid.test(before) || !forgeOid.test(sha)) throw new Error("Use full deployment commit IDs.");
  const row = await readApi(run, cwd, host)(`projects/${encodeURIComponent(path)}/repository/compare?from=${before}&to=${sha}&straight=true`);
  if (row?.compare_timeout !== false) throw new Error("GitLab did not return a usable deployment comparison.");
  return requiredArray(row.commits, "a deployment comparison").flatMap(commit => {
    const oid = typeof commit?.id === "string" && commit.id.toLowerCase();
    return oid && needed.has(oid) ? [oid] : [];
  });
}

async function gitlabFind(...[run, { cwd, repository, head }]: Parameters<NonNullable<ForgeAdapter["find"]>>) {
  const repo = forgeRepository(repository, refs.defaultHost);
  const rows = requiredArray(parseView(await run("glab", cwd, ["mr", "list", "--repo", repo.url,
    `--source-branch=${head}`, "--output", "json"])), "a list of changes");
  const matches = rows.filter(row => row?.state === "opened" && row.source_branch === head &&
    Number.isSafeInteger(row.source_project_id) && row.source_project_id === row.target_project_id);
  if (matches.length === 1) return foundChange(matches[0].web_url, refs.path, repo);
}
