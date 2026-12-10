import { DAY_MS, INSIGHT_RANGES, type InsightInput, type InsightView } from "../core/insights.ts";
import { ledgerPage, LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import { plainWords } from "../core/plain-words.ts";
import type { QuestId } from "../core/ids.ts";
import type { Settings } from "../core/settings.ts";
import { projectStanding } from "../core/standing.ts";
import type { Database } from "../store/db.ts";
import { displayName } from "../store/quests.ts";
import { createQuestRecord } from "./quest-record.ts";
import { attention, dateKey, guard, ideas, jobName, median, openTime, party, phaseKinds, type InsightEvent } from "./insight-overview.ts";
import type { InsightCostReader } from "./spend.ts";
import { workChainMetrics } from "./insight-work-chain.ts";

type Range = { from: number; to: number };
type QuestRow = { questId: QuestId; name: string; kind: "quest" | "outpost"; started: number | null; ended: number | null;
  ending: string | null; dropped: number | string | null; cap: number | null };
const phaseList = phaseKinds.map(kind => `'${kind}'`).join(", ");
const recordedName = (value: string) => plainWords(value) || "Unnamed quest";

function endingOf(row: QuestRow) {
  const retired = row.ending === "outpost-retired";
  const { state } = projectStanding({ closed: true, dropped: !!row.dropped, quest: { kind: row.kind }, openAsks: 0, paused: false,
    keeperFailed: false, keeperActive: false, openSteps: false, blockedSteps: 0, lastActivityAt: 0, now: 0, blockedMinutes: 0 });
  return retired && state === "Done" ? "Retired" : state;
}

export function createInsights(db: Database, readCosts: InsightCostReader, settings: () => Readonly<Settings>) {
  const record = createQuestRecord(db);
  const chain = workChainMetrics(db);
  const earliest = db.prepare<[], number | null>("SELECT min(at) FROM history").pluck();
  const quests = db.prepare<[Range], QuestRow>(`
    WITH endings AS (
      SELECT quest_id, at, kind, detail, row_number() OVER (PARTITION BY quest_id ORDER BY at DESC, id DESC) AS pos
      FROM history WHERE at < @to AND kind IN ('quest-closed', 'outpost-retired', 'quest-reopened')
    ), starts AS (
      SELECT quest_id, MIN(at) AS started FROM history
      WHERE at < @to AND kind IN ('quest-started', 'quest-adopted', 'outpost-started') GROUP BY quest_id
    )
    SELECT q.quest_id AS questId,
      CASE WHEN EXISTS (SELECT 1 FROM quests x WHERE x.name = q.name COLLATE NOCASE AND x.quest_id <> q.quest_id)
        AND q.display_number IS NOT NULL THEN q.name || ' · Quest ' || q.display_number ELSE q.name END AS name,
      q.kind, s.started, e.at AS ended, e.kind AS ending, json_extract(e.detail, '$.dropped') AS dropped, q.spend_cap_usd AS cap
    FROM quests q LEFT JOIN starts s USING (quest_id) LEFT JOIN endings e ON e.quest_id = q.quest_id AND e.pos = 1
    WHERE q.kind <> 'home' AND (
      s.started >= @from OR e.at >= @from OR (s.started IS NOT NULL AND (e.kind IS NULL OR e.kind = 'quest-reopened'))
    ) ORDER BY e.at DESC, q.quest_id
  `);
  const phases = db.prepare<[Range], InsightEvent>(`
    SELECT h.id, h.at, h.quest_id AS questId, h.kind, json_extract(h.detail, '$.id') AS ref
    FROM history h JOIN quests q USING (quest_id)
    WHERE h.at < @to AND q.kind = 'quest' AND h.kind IN (${phaseList})
      AND (h.at >= @from OR NOT EXISTS (
        SELECT 1 FROM history e WHERE e.id = (
          SELECT id FROM history WHERE quest_id = h.quest_id AND at < @from AND kind IN ('quest-closed', 'quest-reopened')
          ORDER BY id DESC LIMIT 1
        ) AND e.kind = 'quest-closed'
      ))
    ORDER BY h.at, h.id
  `);
  const asks = db.prepare<[Range], Parameters<typeof attention>[0][number]>(`
    SELECT h.at, h.kind, json_extract(h.detail, '$.answer.by') AS by,
      json_extract(h.detail, '$.answer.surface') AS surface, a.created_at AS created
    FROM history h LEFT JOIN asks a ON a.id = json_extract(h.detail, '$.id')
    WHERE h.at >= @from AND h.at < @to AND h.kind IN ('ask-opened', 'ask-answered', 'ask-withdrawn')
  `);
  const partyRows = db.prepare<[Range], Parameters<typeof party>[0][number]>(`
    SELECT w.job, 1 AS hires, 0 AS done, 0 AS verified, 0 AS rejected,
      COALESCE(json_extract(h.detail, '$.model'), w.model_family) AS model
    FROM history h JOIN workers w ON w.thread_id = json_extract(h.detail, '$.threadId')
    WHERE h.kind = 'worker-hired' AND h.at >= @from AND h.at < @to
    UNION ALL
    SELECT w.job, 0, COUNT(*), 0, 0, w.model_family
    FROM journal j JOIN workers w ON j.thread_id = w.thread_id CROSS JOIN json_each(j.entries) entry
    WHERE json_extract(entry.value, '$.stamp.doneAt') >= @from AND json_extract(entry.value, '$.stamp.doneAt') < @to
      AND json_extract(entry.value, '$.status') IN ('done', 'verified')
    GROUP BY w.job, w.model_family
    UNION ALL
    SELECT COALESCE(w.job, 'keeper') AS maker_job, 0, 0, SUM(v.result = 'verified'), SUM(v.result = 'rejected'), NULL
    FROM verdicts v LEFT JOIN reports r ON r.verdict_id = v.id
    LEFT JOIN workers w ON w.quest_id = v.quest_id AND w.thread_id = v.maker_thread_id
    LEFT JOIN slot_holders k ON k.quest_id = v.quest_id AND k.thread_id = v.maker_thread_id
    WHERE COALESCE(v.at, r.at) >= @from AND COALESCE(v.at, r.at) < @to AND (w.thread_id IS NOT NULL OR k.thread_id IS NOT NULL)
    GROUP BY maker_job
    UNION ALL
    SELECT COALESCE(w.job, 'keeper') AS maker_job, 0, 0, SUM(json_extract(h.detail, '$.verdict.result') = 'verified'),
      SUM(json_extract(h.detail, '$.verdict.result') = 'rejected'), NULL
    FROM history h LEFT JOIN workers w ON w.quest_id = h.quest_id AND w.thread_id = json_extract(h.detail, '$.verdict.maker')
    LEFT JOIN slot_holders k ON k.quest_id = h.quest_id AND k.thread_id = json_extract(h.detail, '$.verdict.maker')
    WHERE h.kind = 'worker-report' AND h.at >= @from AND h.at < @to
      AND json_type(h.detail, '$.verdict.result') = 'text' AND (w.thread_id IS NOT NULL OR k.thread_id IS NOT NULL)
    GROUP BY maker_job
  `);
  const guardRows = db.prepare<[Range], Parameters<typeof guard>[0][number]>(`
    SELECT COALESCE(a.kind, opened.act, json_extract(h.detail, '$.kind')) AS act, substr(h.kind, 10) AS state,
      COUNT(*) AS count, SUM(CASE WHEN h.kind = 'held-act-approved' AND json_type(h.detail, '$.issuer') = 'null' THEN 1 ELSE 0 END) AS yours
    FROM history h LEFT JOIN held_acts a ON a.id = json_extract(h.detail, '$.id')
    LEFT JOIN (
      SELECT json_extract(detail, '$.id') AS ref, json_extract(detail, '$.kind') AS act
      FROM history WHERE kind = 'held-act-waiting' AND at >= @from AND at < @to
    ) opened ON a.id IS NULL AND opened.ref = json_extract(h.detail, '$.id')
    WHERE h.at >= @from AND h.at < @to AND h.kind IN ('held-act-waiting', 'held-act-approved', 'held-act-declined', 'held-act-used', 'held-act-expired')
    GROUP BY 1, 2 ORDER BY 1, 2
  `);
  const cards = db.prepare<[Range], { applied: number; declined: number }>(`
    SELECT COUNT(CASE WHEN label = 'Settings changes applied' THEN 1 END) AS applied,
      COUNT(CASE WHEN label = 'Settings changes declined' THEN 1 END) AS declined
    FROM transcript_receipts WHERE id LIKE 'settings:%' AND at >= @from AND at < @to
  `);
  const keepers = db.prepare<[Range], { failed: number; replaced: number }>(`
    SELECT COUNT(CASE WHEN kind = 'thread-failed' THEN 1 END) AS failed,
      COUNT(CASE WHEN kind = 'keeper-replaced' THEN 1 END) AS replaced
    FROM history h WHERE at >= @from AND at < @to AND (kind = 'keeper-replaced' OR (kind = 'thread-failed' AND EXISTS (
      SELECT 1 FROM slot_holders WHERE thread_id = json_extract(h.detail, '$.threadId')
    )))
  `);
  const ravenRows = db.prepare<[Range], { received: number; routed: number; started: number; aside: number; waiting: number;
    sent: number; failed: number; unconfirmed: number }>(`
    WITH received AS (
      SELECT COUNT(*) AS received, COUNT(CASE WHEN r.outcome = 'set aside' THEN 1 END) AS aside,
        COUNT(CASE WHEN r.outcome = 'routed' THEN 1 END) AS routed,
        COUNT(CASE WHEN r.outcome = 'routed' AND EXISTS (
          SELECT 1 FROM history h WHERE h.quest_id = r.quest_id AND kind = 'quest-started'
            AND json_extract(h.detail, '$.ravenId') = r.raven_id AND h.at < @to
        ) THEN 1 END) AS started
      FROM ravens r WHERE r.arrived_at >= @from AND r.arrived_at < @to AND r.raven_id IS NOT NULL
    ), replies AS (
      SELECT COUNT(CASE WHEN json_extract(detail, '$.delivery') = 'sent' THEN 1 END) AS sent,
        COUNT(CASE WHEN json_extract(detail, '$.delivery') = 'failed' OR json_extract(detail, '$.sent') = 0 THEN 1 END) AS failed,
        COUNT(CASE WHEN json_extract(detail, '$.delivery') IN ('attempted', 'unconfirmed') THEN 1 END) AS unconfirmed
      FROM history WHERE at >= @from AND at < @to AND kind = 'raven-reply'
    ) SELECT received, routed - started AS routed, started, aside, received - routed - aside AS waiting, sent, failed, unconfirmed
      FROM received, replies
  `);
  const routeTimes = db.prepare<[Range], number>(`
    SELECT h.at - r.arrived_at FROM history h JOIN ravens r
      ON r.raven_id = CASE h.kind WHEN 'quest-started' THEN json_extract(h.detail, '$.ravenId') ELSE json_extract(h.detail, '$.id') END
    WHERE h.at >= @from AND h.at < @to AND r.arrived_at <= h.at
      AND (h.kind = 'quest-started' OR (h.kind = 'raven-outcome' AND json_extract(h.detail, '$.action') = 'route'))
  `).pluck();
  const outposts = db.prepare<[Range], { rounds: number; wakes: number; findings: number }>(`
    SELECT COUNT(CASE WHEN h.kind = 'worker-round-done' THEN 1 END) AS rounds,
      COUNT(CASE WHEN h.kind = 'wake-fired' THEN 1 END) AS wakes,
      COUNT(CASE WHEN h.kind IN ('keeper-check', 'worker-report') AND COALESCE(r.summary, json_extract(h.detail, '$.summary')) <> '' THEN 1 END) AS findings
    FROM history h JOIN quests q USING (quest_id) LEFT JOIN report_records r ON r.history_id = h.id
    WHERE h.at >= @from AND h.at < @to AND q.kind = 'outpost' AND h.kind IN ('worker-round-done', 'wake-fired', 'keeper-check', 'worker-report')
  `);
  const probes = db.prepare<[Range], { probes: number; changed: number }>(`
    SELECT COUNT(*) AS probes, COUNT(CASE WHEN p.status <> (
      SELECT status FROM probe_results earlier WHERE earlier.quest_id = p.quest_id AND earlier.path = p.path AND earlier.id < p.id
      ORDER BY earlier.id DESC LIMIT 1
    ) THEN 1 END) AS changed FROM probe_results p WHERE p.at >= @from AND p.at < @to
  `);
  const probeIdea = db.prepare<[Range], { questId: QuestId; rounds: number }>(`
    SELECT q.quest_id AS questId, COUNT(*) AS rounds FROM history h JOIN quests q USING (quest_id)
    WHERE h.at >= @from AND h.at < @to AND h.kind = 'worker-round-done' AND q.kind = 'outpost' AND q.retired_at IS NULL
      AND COALESCE(json_array_length(q.outpost_charter, '$.probes'), 0) = 0
    GROUP BY questId ORDER BY rounds DESC, questId LIMIT 1
  `);
  const activity = db.prepare<[Range & { limit: number; offset: number }], { id: number; at: number; source: "history" | "receipt" | "probe" | "settings";
    questId: QuestId | null; kind: string; detail: string }>(`
    SELECT id, at, 'history' AS source, quest_id AS questId, kind, detail FROM history
      WHERE at >= @from AND at < @to AND (kind IN ('delivery-sent', 'delivery-held', 'delivery-failed', 'delivery-retry', 'delivery-steer-fallback',
        'held-act-waiting', 'held-act-used', 'held-act-expired', 'held-act-refused-at-use', 'keeper-replaced', 'thread-failed',
        'wake-fired', 'raven-reply', 'spend-held', 'spend-released', 'work-unblocked', 'probe-skipped')
        OR kind = 'quest-closed' AND json_extract(detail, '$.approval.source') = 'auto-close')
    UNION ALL
    SELECT MIN(r.rowid), r.at, 'receipt', o.quest_id, 'delivery', r.label
      FROM transcript_receipts r JOIN outbox o ON o.id = substr(r.id, 10)
      WHERE r.at >= @from AND r.at < @to AND r.id LIKE 'delivery:%'
      AND NOT EXISTS (SELECT 1 FROM history h WHERE h.at = r.at AND h.quest_id = o.quest_id AND h.kind = 'delivery-sent')
      GROUP BY r.at, r.thread_id, r.label, o.quest_id
    UNION ALL
    SELECT id, at, 'probe', quest_id, status, '' FROM probe_results WHERE at >= @from AND at < @to
    UNION ALL
    SELECT MIN(id), at, 'settings', NULL, 'applied', '' FROM settings_history WHERE at >= @from AND at < @to AND migrated = 0 GROUP BY at, thread_id
    ORDER BY at DESC, source, id DESC LIMIT @limit OFFSET @offset
  `);

  function activityPage(window: Range, offset: number): InsightView["activity"] {
    const page = ledgerPage(activity.all({ ...window, limit: LEDGER_PAGE_SIZE + 1, offset }), offset, LEDGER_PAGE_SIZE);
    return { next: page.nextOffset, rows: page.items.map(({ id, at, source, questId, kind, detail }) => {
      const title = questId ? recordedName(displayName(db, questId) ?? "Quest") : "";
      const base = { key: `${source}:${id}`, at, questId, title };
      if (source === "receipt") return { ...base, label: "Update delivered", text: plainWords(detail) };
      if (source === "probe") return { ...base, label: "Outpost probe ran", text: kind === "ok" ? "Passed" : kind === "warn" ? "Warning" : "Failed" };
      if (source === "settings") return { ...base, label: "Settings changes applied", text: "" };
      const row = record.presentEvent({ id, at, questId: questId!, kind, detail });
      return { ...base, label: kind === "quest-closed" ? "Quest closed automatically" : row.label,
        text: row.source ? "" : row.text, title: row.title };
    }) };
  }

  return async ({ range, tab, offset }: InsightInput, now = Date.now()): Promise<InsightView> => {
    const window: Range = { from: now - INSIGHT_RANGES[range] * DAY_MS, to: now };
    const { from, to } = window;
    const collectingSince = earliest.get() ?? null;
    const base = { from, to, collectingSince };
    if (tab === "activity") return { ...base, activity: activityPage(window, offset) };
    const selected = quests.all(window).map(row => ({ ...row, name: recordedName(row.name) }));
    const cost = selected.length ? await readCosts(selected.map(q => q.questId), tab === "spend", from, to)
      : { costs: new Map<string, number | null>(), turns: [], partial: false };
    const effective = settings();
    const usd = (questId: QuestId) => cost.costs.get(questId) ?? null;
    if (tab === "spend") {
      const byCost = selected.map(({ questId, name, cap }) => ({ questId, name, usd: usd(questId), cap: cap ?? effective.spendCapPerQuestUsd }))
        .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || a.name.localeCompare(b.name));
      const page = ledgerPage(byCost.slice(offset, offset + LEDGER_PAGE_SIZE + 1), offset, LEDGER_PAGE_SIZE);
      const days = new Map<string, number>(), jobs = new Map<string, number>(), models = new Map<string, number>();
      const add = (map: Map<string, number>, key: string, amount: number) => map.set(key, (map.get(key) ?? 0) + amount);
      for (const turn of cost.turns) {
        add(days, dateKey(turn.at), turn.usd);
        add(jobs, jobName(turn.job), turn.usd);
        add(models, plainWords(turn.model) || "Model not recorded", turn.usd);
      }
      const ranked = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1]).map(([name, usd]) => ({ name, usd }));
      return { ...base, spend: { partial: cost.partial,
        days: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, usd]) => ({ day, usd })),
        jobs: ranked(jobs), models: ranked(models), quests: { rows: page.items, next: page.nextOffset } } };
    }
    const ended = selected.filter(q => q.ended !== null && q.ended >= from && q.ending !== "quest-reopened");
    const done = ended.filter(q => q.ending === "quest-closed" && !q.dropped);
    const dropped = ended.filter(q => q.ending === "quest-closed" && !!q.dropped).length;
    const retired = ended.filter(q => q.ending === "outpost-retired").length;
    const duration = ({ started, ended }: QuestRow) => started === null || ended === null || started > ended ? null : ended - started;
    const page = ledgerPage(ended.slice(offset, offset + LEDGER_PAGE_SIZE + 1), offset, LEDGER_PAGE_SIZE);
    const closeMs = median(done.flatMap(q => duration(q) ?? []));
    const costPerQuest = done.length && done.every(q => usd(q.questId) !== null) ? done.reduce((sum, q) => sum + usd(q.questId)!, 0) / done.length : null;
    const measured = selected.filter(q => usd(q.questId) !== null).sort((a, b) => usd(b.questId)! - usd(a.questId)!);
    const total = measured.reduce((sum, q) => sum + usd(q.questId)!, 0);
    const largest = measured.length > 1 && total > 0 ? { ...measured[0], share: usd(measured[0].questId)! / total } : undefined;
    const { guard: held, repeated } = guard(guardRows.all(window));
    const withoutProbe = probeIdea.get(window);
    const view = {
      started: selected.filter(q => q.kind === "quest" && q.started !== null && q.started >= from).length,
      completed: done.length, dropped, retired, closeMs, costPerQuest,
      ...attention(asks.all(window), from, to), time: openTime(phases.all(window), from, to),
      party: party(partyRows.all(window)), workChain: chain(window), guard: held, settingsCards: cards.get(window)!,
      keepers: keepers.get(window)!, ravens: { ...ravenRows.get(window)!, routeMs: median(routeTimes.all(window)) },
      outposts: { ...outposts.get(window)!, ...probes.get(window)! },
      ended: { next: page.nextOffset, rows: page.items.map(q => ({ questId: q.questId, name: q.name, kind: q.kind,
        at: q.ended!, ending: endingOf(q), durationMs: duration(q), usd: usd(q.questId) })) },
    };
    return { ...base, overview: { ...view, ideas: ideas({ view, ravenEnabled: !!effective.ravenSource.trim(), repeated, largest,
      probe: withoutProbe && { rounds: withoutProbe.rounds, name: recordedName(displayName(db, withoutProbe.questId) ?? "An outpost") } }) } };
  };
}

export type Insights = ReturnType<typeof createInsights>;
