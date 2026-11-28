import { isAbsolute } from "node:path";
import type { VerifiedWork } from "../shared/closing";
import { gitOidSchema } from "../shared/placement";
import { pullRequestHead, pullRequestVerified, type PullRequest } from "../shared/pull-request";
import type { JournalEntry } from "../shared/schema";
import { execGit } from "./exec-git";
import { CHECKER_SNAPSHOT_EVIDENCE } from "./journal/engine";
import { evidenceCommit, submittedCommit } from "./journal/submission-commit";
import type { TavernRuntime } from "./runtime";

export function checkedCommitSubjects(entries: JournalEntry[]) {
  const subjects = new Set<string>();
  for (const entry of entries) {
    const legacyVerdict = entry.submissionSubject === undefined && entry.review &&
      evidenceCommit(entry.review.evidence.filter(item => item.detail !== CHECKER_SNAPSHOT_EVIDENCE));
    const subject = legacyVerdict || submittedCommit(entry);
    if (subject) subjects.add(subject);
  }
  return [...subjects].sort();
}

function git(root: string, args: string[]) {
  return execGit(root, args, { encoding: "utf8", readOnly: true, timeout: 15_000, extra: { GIT_NO_REPLACE_OBJECTS: "1" } });
}

async function projectCheckout(runtime: TavernRuntime, projectId: string) {
  const { bb } = runtime;
  const [project, { primaryHostId }] = await Promise.all([bb.sdk.projects.get({ projectId }), bb.sdk.system.config()]);
  const sources = project.sources.filter(source => source.hostId === primaryHostId && source.projectId === projectId);
  const source = sources.find(source => source.isDefault) ?? sources[0];
  if (!source || !isAbsolute(source.path)) return null;
  const root = source.path;
  const environments = await bb.sdk.environments.list({ projectId, hostId: source.hostId, path: root });
  const branches = new Set(environments.filter(e => e.projectId === projectId && e.hostId === source.hostId && e.path === root && e.isGitRepo && !e.isWorktree)
    .flatMap(e => e.defaultBranch ? [e.defaultBranch.replace(/^refs\/heads\//, "")] : []));
  if (branches.size === 1) return { root, base: [...branches][0]! };
  // Scratch repos can lack a registered default branch; never infer the base from the checked-out work branch.
  const conventional = branches.size === 0 && !project.gitRemoteUrl
    ? (await git(root, ["for-each-ref", "--format=%(refname)", "refs/heads/main", "refs/heads/master"])).split("\n").filter(ref => ref === "refs/heads/main" || ref === "refs/heads/master")
    : [];
  return { root, base: conventional.length === 1 ? conventional[0]!.slice("refs/heads/".length) : null };
}

async function resolveCommit(runtime: TavernRuntime, root: string, subject: string) {
  try {
    const candidate = (await git(root, ["rev-parse", `--disambiguate=${subject}`])).trim();
    if (!gitOidSchema.safeParse(candidate).success) return;
    const oid = (await git(root, ["rev-parse", "--verify", "--end-of-options", `${candidate}^{commit}`])).trim();
    if (oid === candidate) return oid;
  } catch (error) { runtime.bb.log.warn(`Tavern could not resolve ${subject} for Conclude: ${String(error)}`); }
}

async function ancestor(root: string, commit: string, head: string) {
  try { await git(root, ["merge-base", "--is-ancestor", commit, head]); return true; }
  catch (error) {
    if ([1, 128].includes(Number((error as { code?: number }).code))) return false;
    throw error;
  }
}

const prName = (pr: PullRequest) => {
  const number = new URL(pr.url).pathname.match(/\/(?:pull|pulls|pr|merge_requests)\/([1-9]\d*)\/?$/)?.[1];
  return number ? `PR #${number}` : `PR ${pr.url}`;
};

export async function previewVerifiedWork(runtime: TavernRuntime, projectId: string | null, keeperThreadId: string,
  subjects: string[], pullRequests: PullRequest[], unmergedReason?: string) {
  const work: VerifiedWork[] = [];
  if (!subjects.length) return { work, hasUnmerged: false };
  const checkout = projectId ? await projectCheckout(runtime, projectId).catch(error => {
    runtime.bb.log.warn(`Tavern could not read the project checkout for Conclude: ${String(error)}`);
    return null;
  }) : null;
  const prs = pullRequests.filter(pr => pr.projectId === projectId && pr.keeperThreadId === keeperThreadId &&
    (pr.owner === keeperThreadId || pr.owner === pr.memberThreadId) && pr.owner !== "user" && pr.state !== "closed")
    .sort((a, b) => Number(b.state === "merged") - Number(a.state === "merged"));
  const missing: string[] = [], seen = new Set<string>();
  const reason = unmergedReason?.trim();
  const tracking = checkout?.base ? `refs/remotes/origin/${checkout.base}` : null;
  for (const subject of subjects) {
    const resolved = gitOidSchema.safeParse(subject).success ? subject : checkout ? await resolveCommit(runtime, checkout.root, subject) : undefined;
    const commit = resolved ?? subject;
    if (seen.has(commit)) continue;
    seen.add(commit);
    const refs = checkout && resolved ? await git(checkout.root, ["for-each-ref", "--format=%(refname)", "--contains", resolved,
      "refs/heads", ...(tracking ? [tracking] : [])]).then(output => output.trim().split("\n").filter(Boolean)).catch(error => {
      runtime.bb.log.warn(`Tavern could not check branches for ${resolved}: ${String(error)}`);
      return [];
    }) : [];
    if (checkout?.base && (refs.includes(`refs/heads/${checkout.base}`) || (tracking && refs.includes(tracking)))) {
      work.push({ commit, location: `On ${checkout.base}` });
      continue;
    }
    let pr: PullRequest | undefined;
    if (resolved) for (const candidate of prs) {
      const head = pullRequestHead(candidate);
      if (head === resolved || (candidate.verdict?.commit === resolved && pullRequestVerified(candidate)) ||
          (checkout && await ancestor(checkout.root, resolved, head))) {
        pr = candidate;
        break;
      }
    }
    if (pr?.state === "merged") {
      work.push({ commit, location: `In ${prName(pr)}, merged` });
      continue;
    }
    missing.push(commit);
    if (!reason) continue;
    const branch = refs.find(ref => ref.startsWith("refs/heads/"))?.slice("refs/heads/".length);
    const location = pr ? `In ${prName(pr)}, open` : branch ? `On branch ${branch}, ${checkout?.base ? "not merged" : "merge not confirmed"}` : "Merge not confirmed";
    work.push({ commit, location: `${location}: ${reason}` });
  }
  if (missing.length && !reason) throw new Error(`Open the merge ask for ${missing.join(", ")} and land the work before Conclude, or pass unmerged: { reason } if it should stay unmerged.`);
  return { work, hasUnmerged: missing.length > 0 };
}
