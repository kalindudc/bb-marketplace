import { flagsMatch, option, positionals } from "./argv.ts";
import { githubApiMethod, githubApiPath } from "./forge-github.ts";
import { probe, targetOf, type ForgeAdapter, type ForgeLookup } from "./forges.ts";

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
      if (!["POST", "PUT", "PATCH"].includes(githubApiMethod(api))) return;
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
    if (group === "mr" && verb === "create" && args.some(arg => /^--(?:draft|wip)(?:=true)?$/.test(arg))) return { kind: "draft", target: "draft merge request" };
  },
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
