import type { WorkChainMetrics } from "../core/insights.ts";
import type { Database } from "../store/db.ts";
import { jobName, median } from "./insight-overview.ts";

type Range = { from: number; to: number };
type Check = { id: string; rootId: string | null; questId: string; start: number | null; at: number | null; job: string | null;
  result: string; confirmed: number; checker: string; cost: number | null };

export function workChainMetrics(db: Database) {
  const checks = db.prepare<[Range], Check>(`SELECT v.id, v.supersedes AS rootId, v.quest_id AS questId, v.at,
    (SELECT MIN(h.at) FROM history h WHERE h.quest_id = v.quest_id AND h.kind IN ('quest-started', 'quest-adopted', 'outpost-started')) AS start,
    COALESCE(m.job, CASE WHEN k.thread_id IS NOT NULL THEN 'keeper' END) AS job,
    v.result, v.maker_confirmed AS confirmed, v.checker_thread_id AS checker, c.cost_at_end AS cost
    FROM verdicts v LEFT JOIN workers m ON m.thread_id = v.maker_thread_id AND m.quest_id = v.quest_id
    LEFT JOIN slot_holders k ON k.thread_id = v.maker_thread_id AND k.quest_id = v.quest_id
    LEFT JOIN workers c ON c.thread_id = v.checker_thread_id AND c.quest_id = v.quest_id
    WHERE (v.at IS NULL OR v.at < @to) AND v.quest_id IN (SELECT quest_id FROM verdicts WHERE at >= @from AND at < @to)
    ORDER BY v.rowid`);
  const handoffs = db.prepare<[Range], { actions: number; shared: number }>(`SELECT
    (SELECT COUNT(*) FROM workers WHERE hired_at >= @from AND hired_at < @to AND hired_by_revision IS NOT NULL)
      + COUNT(CASE WHEN kind = 'worker-told' THEN 1 END) AS actions,
    COUNT(CASE WHEN kind = 'handoff' THEN 1 END) AS shared
    FROM history WHERE at >= @from AND at < @to AND kind IN ('worker-told', 'handoff')`);

  return (window: Range): WorkChainMetrics => {
    const rows = checks.all(window);
    const totals = new Map<string, { job: string; checked: number; rejected: number }>();
    const partial = new Set(rows.filter(row => row.at === null).map(row => row.questId));
    const byId = new Map<string, Check>();
    const root = new Map<string, string>();
    const timings = new Map<string, { first: number; last: number; included: boolean }>();
    const rounds: number[] = [];
    const costs = new Map<string, number | null>();
    const verified = new Set<string>();
    let verifiedInRange = 0;
    for (const row of rows) {
      byId.set(row.id, row);
      const first = row.rootId && root.get(row.rootId) || row.id;
      root.set(row.id, first);
      if (row.at === null) continue;
      const included = row.at >= window.from;
      if (included && row.job) {
        const count = totals.get(row.job) ?? { job: jobName(row.job), checked: 0, rejected: 0 };
        count.checked++;
        count.rejected += Number(row.result === "rejected");
        totals.set(row.job, count);
      }
      if (row.result !== "verified" || !row.confirmed) continue;
      if (!partial.has(row.questId) && row.start !== null && row.at >= row.start) {
        const elapsed = row.at - row.start;
        const time = timings.get(row.questId) ?? { first: elapsed, last: elapsed, included: false };
        time.first = Math.min(time.first, elapsed);
        time.last = Math.max(time.last, elapsed);
        time.included ||= included;
        timings.set(row.questId, time);
      }
      if (verified.has(first)) continue;
      verified.add(first);
      if (!included || partial.has(row.questId)) continue;
      verifiedInRange++;
      let count = 0;
      for (let check: Check | undefined = row; check; check = check.rootId ? byId.get(check.rootId) : undefined) {
        costs.set(check.checker, check.cost);
        count++;
      }
      rounds.push(count);
    }
    const times = [...timings.values()].filter(time => time.included);
    const { actions, shared } = handoffs.get(window)!;
    return { firstMs: median(times.map(time => time.first)), lastMs: median(times.map(time => time.last)), rounds: median(rounds),
      reworkRate: rounds.length ? rounds.filter(count => count > 1).length / rounds.length : null,
      costPerStep: verifiedInRange && [...costs.values()].every(cost => cost !== null)
        ? [...costs.values()].reduce<number>((sum, cost) => sum + cost!, 0) / verifiedInRange : null,
      handoffShare: actions ? shared / actions : null,
      rejects: [...totals.values()].sort((a, b) => a.job.localeCompare(b.job)).map(row => ({ ...row, rate: row.rejected / row.checked })),
    };
  };
}
