import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId } from "../core/ids.ts";
import { ledgerPage, LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import type { Settings } from "../core/settings.ts";
import type { OutpostView, WorkerDetails } from "../core/surfaces-rpc.ts";
import type { WorkState } from "../core/work.ts";
import { guardHost } from "../host/guard-contract.ts";
import type { Database } from "../store/db.ts";
import { readCharter } from "../store/probes.ts";
import { checkoutForge } from "./forges/state.ts";

export function sourceLink(value: string | null) {
  const url = value ? URL.parse(value) : null;
  return url && /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
}

const needKeeper = "(state IN ('approved', 'deploy-failed') OR state = 'changes-requested' AND owner_thread_id IS NULL)";

export function questWorkSummary(db: Database, questId: QuestId) {
  const workCounts = db.prepare<[QuestId], { state: WorkState; count: number }>(`
    SELECT state, COUNT(*) AS count FROM work_items WHERE quest_id = ? GROUP BY state
  `).all(questId);
  const { openPrs, mergedPrs, prsNeedKeeper, deploys } = db.prepare<[{ questId: QuestId }], {
    openPrs: number; mergedPrs: number; prsNeedKeeper: number; deploys: number;
  }>(`
    SELECT COUNT(*) FILTER (WHERE url IS NOT NULL AND state IN ('planned', 'draft', 'in-review', 'changes-requested', 'approved', 'queued')) AS openPrs,
      COUNT(*) FILTER (WHERE state IN ('merged', 'deployed', 'deploy-failed', 'reverted')) AS mergedPrs,
      COUNT(*) FILTER (WHERE ${needKeeper}) AS prsNeedKeeper,
      (SELECT COUNT(DISTINCT deployment) FROM work_deployments WHERE quest_id = @questId) AS deploys
    FROM work_items WHERE quest_id = @questId AND kind = 'pr'
  `).get({ questId })!;
  return { workCounts, workSummary: { openPrs, mergedPrs, deploys }, prsNeedKeeper };
}

export function surfaceWorkPage(db: Database, { questId, offset, query, state }: {
  questId: QuestId; offset: number; query: string; state?: WorkState;
}) {
  const rows = db.prepare<[{ questId: QuestId; query: string; state: WorkState | null; offset: number; limit: number }], {
    id: string; title: string; track: string; kind: "pr" | "deploy" | "rollback";
    owner: string | null; state: WorkState; url: string | null; needsKeeper: number;
  }>(`
    SELECT id, title, track, kind, owner_thread_id AS owner, state, url, ${needKeeper} AS needsKeeper
    FROM work_items WHERE quest_id = @questId AND (@state IS NULL OR state = @state)
      AND (@query = '' OR instr(lower(id || ' ' || track || ' ' || title || ' ' || coalesce(url, '')), lower(@query)) > 0)
    ORDER BY needsKeeper DESC, track COLLATE NOCASE, updated_at DESC, rowid DESC LIMIT @limit OFFSET @offset
  `).all({ questId, offset, query, state: state ?? null, limit: LEDGER_PAGE_SIZE + 1 });
  const { items, nextOffset } = ledgerPage(rows, offset, LEDGER_PAGE_SIZE);
  const deploys = db.prepare<[QuestId, string], {
    item: string; id: number; environment: string; state: string; url: string | null;
  }>(`
    SELECT w.item, d.id, d.environment, d.state, d.url FROM work_deployments w
    JOIN deployments d ON d.id = w.deployment
    WHERE w.quest_id = ? AND w.item IN (SELECT value FROM json_each(?))
    ORDER BY d.at DESC, d.id DESC
  `).all(questId, JSON.stringify(items.map(item => item.id)));
  const byItem = new Map<string, Omit<(typeof deploys)[number], "item">[]>();
  for (const { item, ...deploy } of deploys) {
    const links = byItem.get(item) ?? [];
    links.push({ ...deploy, url: sourceLink(deploy.url) });
    byItem.set(item, links);
  }
  return { items: items.map(row => ({ ...row, url: sourceLink(row.url), needsKeeper: !!row.needsKeeper, deploys: byItem.get(row.id) ?? [] })),
    nextOffset };
}

export function outpostView(db: Database, questId: QuestId, probeApproved: (path: string) => boolean): OutpostView {
  const { probes, ...charter } = readCharter(db, questId);
  const results = db.prepare<[QuestId, string], OutpostView["probes"][number]>(`
    WITH results AS (
      SELECT path, at, status, summary, row_number() OVER newest AS rank,
        lag(status, 1, 'ok') OVER (PARTITION BY path ORDER BY id) AS before
      FROM probe_results WHERE quest_id = ? AND path IN (SELECT value FROM json_each(?))
      WINDOW newest AS (PARTITION BY path ORDER BY id DESC)
    )
    SELECT path, status, summary, changedAt FROM (
      SELECT *, MAX(CASE WHEN status <> before THEN at END) OVER (PARTITION BY path) AS changedAt FROM results
    ) WHERE rank = 1
  `).all(questId, JSON.stringify(probes));
  const byPath = new Map(results.map(row => [row.path, row]));
  const rounds = db.prepare<[QuestId, QuestId], OutpostView["rounds"][number]>(`
    WITH rounds AS (
      SELECT json_extract(detail, '$.threadId') AS threadId, MAX(at) AS at
      FROM history WHERE quest_id = ? AND kind = 'worker-round-done' GROUP BY threadId
    )
    SELECT w.thread_id AS threadId, w.name, rounds.at
    FROM workers w LEFT JOIN rounds ON rounds.threadId = w.thread_id
    WHERE w.quest_id = ? AND w.round_interval_ms IS NOT NULL ORDER BY w.rowid
  `).all(questId, questId);
  return { ...charter, rounds, probes: probes.map(path => ({
    ...(byPath.get(path) ?? { path, status: null, changedAt: null, summary: null }), approved: probeApproved(path),
  })) };
}

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;
export function workerPlacement(bb: BbPluginApi, profiles: Readonly<Settings>["forgeProfiles"]) {
  const host = bb.hosts.experimental_client({ contract: guardHost });
  let machines: ReturnType<BbPluginApi["sdk"]["hosts"]["experimental_listProviders"]> | undefined;
  const checkouts = new Map<string, Promise<WorkerDetails["placement"]>>();
  return async (thread: Thread) => {
    const { environmentId, projectId } = thread;
    if (!environmentId) return undefined;
    const existing = checkouts.get(environmentId);
    if (existing) return existing;
    const read = async () => {
      const environment = await bb.sdk.environments.get({ environmentId }).catch(() => null);
      if (!environment || environment.projectId !== projectId) return;
      const selection = environment.environmentProviderSelection?.machine;
      const remote = selection?.type === "new";
      const info = environment.isGitRepo && environment.path
        ? await host.call("checkoutInfo", { path: environment.path }, { hostId: environment.hostId }).catch(() => null) : null;
      const forge = checkoutForge(info?.origin ?? null, profiles);
      if (remote) {
        const id = selection.machineProviderId;
        machines ??= bb.sdk.hosts.experimental_listProviders().catch(() => []);
        const provider = (await machines).find(row => row.id === id)?.displayName ?? id;
        return { label: info?.head ? `checkout at ${info.head.slice(0, 7)} · ${provider}` : `checkout not read · ${provider}`,
          remote, forge };
      }
      const name = environment.name ?? environment.branchName;
      const checkout = environment.isWorktree ? (name ? `worktree ${name}` : "worktree") : "checkout";
      return { label: `${checkout} · ${process.platform === "darwin" ? "this Mac" : "this machine"} · Pi`, remote, forge };
    };
    const pending = read();
    checkouts.set(environmentId, pending);
    return pending;
  };
}
