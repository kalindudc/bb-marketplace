import { httpsLink } from "../../shared/raven";
import { leadAncestors } from "../keeper/leads";
import type { Keeper } from "../keeper/service";
import { isOpenQuest } from "../liveness";

const timestamp = /^\d{10}\.\d{6}$/;
const branchKey = (repository: string, branch: string) => branch && !/[\x00-\x20\x7f]/.test(branch) ? `branch:${repository}:${branch}` : null;

function repository(url: URL, path: string) {
  const parts = path.replace(/(?:\.git)?\/$|\.git$/u, "").split("/").slice(1);
  return parts.length >= 2 && parts.every(part => /^[\w.-]+$/u.test(part) && part !== "." && part !== "..")
    ? `${url.host}/${parts.join("/")}` : null;
}

export function ravenLinkKey(value: string): string | null {
  const url = httpsLink(value);
  if (!url) return null;
  const path = url.pathname;
  const archive = /^\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})\/?$/.exec(path);
  const chat = /^\/client\/[A-Z0-9]+\/([A-Z0-9]+)\/thread\/\1-(\d{10}\.\d{6})\/?$/.exec(path);
  if (archive || chat) {
    const root = url.searchParams.get("thread_ts") ?? (archive ? `${archive[2]}.${archive[3]}` : chat![2]!);
    return timestamp.test(root) ? `chat:${(archive ?? chat)![1]}:${root}` : null;
  }
  const pr = /^(\/.+?)(?:\/-)?\/(?:pull|merge_requests)\/([1-9]\d*)(?:\/|$)/.exec(path);
  if (pr) {
    const repo = repository(url, pr[1]!);
    return repo ? `pr:${repo}/${pr[2]}` : null;
  }
  const branch = /^(\/.+?)(?:\/-)?\/(tree|compare)\/(.+)$/.exec(path);
  if (branch) {
    const repo = repository(url, branch[1]!);
    if (!repo) return null;
    try {
      const tail = decodeURIComponent(branch[3]!);
      return branchKey(repo, branch[2] === "tree" ? tail : tail.split("...")[1] ?? "");
    } catch { return null; }
  }
  return null;
}

export const linkKeys = (links: readonly string[]) => [...new Set(links.map(ravenLinkKey).filter(key => key !== null))];
const urlsIn = (text: string) => [...text.matchAll(/https:\/\/[^\s<>"`\])}]+/gi)].map(match => match[0].replace(/[.,;!]+$/, ""));
const evidence = (items: readonly { kind: string; ref: string }[]) => items.filter(item => item.kind === "url" || item.kind === "pr").map(item => item.ref);
export type QuestLinks = { id: string; keeper: string; keys: string[] };

export function questLinks(k: Keeper): QuestLinks[] {
  const live = k.store.all("quests").filter(q => isOpenQuest(q) && q.deletedAt == null);
  const keys = new Map(live.map(q => [q.id, new Set<string>()]));
  const add = (id: string | null, values: string[]) => {
    const bucket = id && keys.get(id);
    if (bucket) for (const key of linkKeys(values)) bucket.add(key);
  };
  for (const route of k.store.all("routes")) {
    if ((route.kind !== "new-quest" && route.kind !== "steer") || !route.sourceMessageId) continue;
    const ids = route.boardQuestIds?.length ? route.boardQuestIds : route.boardQuestId ? [route.boardQuestId] : [];
    if (!ids.some(id => keys.has(id)) || k.store.messageWasCancelled(route.sourceMessageId)) continue;
    const receipt = k.store.messageReceipt(route.keeperThreadId, route.sourceMessageId, true);
    if (receipt) for (const id of ids) add(id, urlsIn(receipt.text));
  }
  for (const report of k.store.all("reports")) add(report.boardQuestId, [...evidence(report.evidence), ...report.artifacts.flatMap(urlsIn)]);
  for (const summary of k.store.all("summaries")) add(summary.boardQuestId, evidence(summary.links));
  for (const pr of k.store.all("pullRequests")) {
    add(pr.boardQuestId, [pr.url]);
    const repo = ravenLinkKey(pr.url)?.match(/^pr:(.*)\/\d+$/)?.[1];
    const branch = repo && pr.head && branchKey(repo, pr.head);
    if (branch && pr.boardQuestId) keys.get(pr.boardQuestId)?.add(branch);
  }
  for (const ask of k.store.all("asks")) {
    const merge = ask.kind === "merge" ? ask.target?.merge : undefined;
    if (!merge || !ask.boardQuestId || !keys.has(ask.boardQuestId)) continue;
    if (merge.pullRequest) add(ask.boardQuestId, [merge.pullRequest]);
    const url = httpsLink(merge.repository) ?? (merge.repository.includes(".") ? httpsLink(`https://${merge.repository}`) : null);
    const repo = url && repository(url, url.pathname);
    const key = repo && merge.sourceBranch && branchKey(repo, merge.sourceBranch);
    if (key) keys.get(ask.boardQuestId)?.add(key);
  }
  return live.map(q => {
    for (const entry of k.journal.linkedEntries(q.id)) add(q.id, [...evidence(entry.evidence), ...evidence(entry.links)]);
    const owner = leadAncestors(k.store, q.id).at(-1)?.parentKeeperThreadId ?? q.keeperThreadId;
    return { id: q.id, keeper: k.succession.current(owner), keys: [...keys.get(q.id)!] };
  });
}

export function ravenMatchReason(matches: ReadonlyArray<{ keeperThreadId: string }>, owners = new Set(matches.map(match => match.keeperThreadId))) {
  return owners.size > 1 ? "Multiple Keepers match; ask the user if the context is unclear."
    : matches.length ? "Matched recorded links on a live quest." : "No live quest matched.";
}

export function routeRaven(links: readonly string[], quests: readonly QuestLinks[], home: string | null, homeConfigured = home !== null) {
  const keys = new Set(linkKeys(links));
  const matched = quests.filter(quest => quest.keys.some(key => keys.has(key)));
  const matches = matched.map(quest => ({ questId: quest.id, keeperThreadId: quest.keeper }));
  const owners = new Set(matches.map(match => match.keeperThreadId));
  return {
    keeper: homeConfigured ? home : owners.size === 1 ? matched[0]!.keeper : null,
    questIds: matched.map(quest => quest.id),
    matches,
    reason: ravenMatchReason(matches, owners),
  };
}
