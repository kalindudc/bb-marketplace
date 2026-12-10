import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId } from "../core/ids.ts";
import { ledgerPage, LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import type { WorkerJob } from "../core/jobs.ts";
import { journalOrder } from "../core/journal.ts";
import { compareAsks, projectNeeds } from "../core/needs.ts";
import { LOOKED_TAG, surfacesRpc, type RowIdentity, type WorkerDetails } from "../core/surfaces-rpc.ts";
import type { Database } from "../store/db.ts";
import type { JournalStore } from "../store/journal.ts";
import { readGlobalPause } from "../store/pause.ts";
import { readPlan } from "../store/plans.ts";
import { displayName, listQuests, readQuest } from "../store/quests.ts";
import { readKeeperTakeover, readSlot } from "../store/slots.ts";
import { countIntake, readIntake } from "../store/ravens.ts";
import { markLooked, sinceGroups, sinceHistory } from "../store/looked.ts";
import { exactLedgerRecord, ledgerCounts, searchLedger } from "../store/surface-ledger.ts";
import type { Home } from "./home.ts";
import type { Spend } from "./spend.ts";
import { createInsights } from "./insights.ts";
import type { Asks } from "./asks.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { finalFailure, retiredThread, type QuestService } from "./quests.ts";
import { pendingSettings } from "./settings/rpc.ts";
import { createQuestRecord, presentPlanNote, takeoverWords } from "./quest-record.ts";
import type { SettingsStore } from "./settings/store.ts";
import { latestStatus } from "../store/status.ts";
import { cleanupWorker } from "../store/worker-hygiene.ts";
import { partyWorkerRecord, workerChains } from "../store/work-chain.ts";
import { listWakes } from "../store/wakes.ts";
import { outpostView, surfaceWorkPage, questWorkSummary, workerPlacement } from "./surface-data.ts";
import { approvedProbe } from "./probes.ts";

export function registerSurfacesRpc(bb: BbPluginApi, db: Database, quests: QuestService,
  asks: Asks, settings: SettingsStore, journal: JournalStore, home: Home, spend: Spend,
) {
  function clientOnly(kind: string) {
    if (kind !== "client") throw new experimental_PluginRpcRefusal({
      code: "forbidden", message: "Use the Tavern client to view these surfaces.",
    });
  }
  function requireQuest(questId: QuestId) {
    const quest = readQuest(db, questId);
    if (!quest) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Quest not found." });
    return quest;
  }
  const workersRunning = db.prepare<[], number>(`SELECT COUNT(*) FROM worker_activity a JOIN quests q USING (quest_id)
    WHERE a.running_since IS NOT NULL AND q.state = 'open' AND q.retired_at IS NULL`).pluck();
  const close = db.prepare<[QuestId], { at: number; dropped: number }>(`
    SELECT at, COALESCE(json_extract(detail, '$.dropped'), 0) AS dropped
    FROM history WHERE quest_id = ? AND kind IN ('quest-closed', 'outpost-retired') ORDER BY id DESC LIMIT 1`);
  const roomTally = db.prepare<[number, number], { closed: number; answered: number }>(`
    SELECT COUNT(DISTINCT CASE WHEN kind = 'quest-closed' AND COALESCE(json_extract(detail, '$.dropped'), 0) = 0
      THEN quest_id END) AS closed,
      COUNT(CASE WHEN kind = 'ask-answered' AND json_extract(detail, '$.answer.by') = 'user' THEN 1 END) AS answered
    FROM history WHERE at >= ? AND at < ? AND kind IN ('quest-closed', 'ask-answered')
  `);
  const criterionEvidence = db.prepare<[QuestId], { id: string; verdict: string | null; work: string | null }>(`
    SELECT d.criterion AS id, COALESCE((SELECT json_quote(r.evidence) FROM report_records r WHERE r.verdict_id = v.id), v.evidence) AS verdict,
      w.title AS work FROM done_when_evidence d
    LEFT JOIN verdicts v ON v.quest_id = d.quest_id AND v.id = d.evidence
    LEFT JOIN work_items w ON w.quest_id = d.quest_id AND w.id = d.evidence
    WHERE d.quest_id = ?
  `);
  const workerVerdicts = db.prepare<[QuestId], NonNullable<WorkerDetails["verdict"]> & { threadId: string }>(`
    SELECT checker_thread_id AS threadId, result, commit_sha AS "commit", tree_sha AS tree FROM verdicts
    WHERE rowid IN (SELECT MAX(rowid) FROM verdicts WHERE quest_id = ? GROUP BY checker_thread_id)
  `);
  const orderedSteps = (threadId: string) => journalOrder(journal.read(threadId));
  const record = createQuestRecord(db);
  const insights = createInsights(db, spend.insights, settings.read);

  bb.rpc.register(surfacesRpc, {
    insights(input, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      return insights(input);
    },
    async "rows.identity"({ threadIds }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const ids = [...new Set(threadIds)];
      if (!ids.some(id => resolveThreadIdentity(db, id))) return [];
      const standings = new Map((await quests.standing()).map(row => [row.quest.questId, row]));
      return ids.flatMap<RowIdentity>(threadId => {
        const owner = resolveThreadIdentity(db, threadId);
        if (!owner) return [];
        const root = owner.job === "descendant" ? resolveThreadIdentity(db, owner.rootThreadId) : owner;
        const standing = standings.get(owner.questId);
        if (!root || root.job === "descendant" || !standing) return [];
        return [{
          threadId, questId: owner.questId, kind: owner.questKind,
          job: root.job === "keeper" && owner.questKind === "home" ? "home-keeper" : root.job,
          former: root.job === "keeper" && root.state === "fenced",
          ...(root.job === "keeper" && root.state === "fenced" && { formerName: root.name }),
          descendant: owner.job === "descendant", standing,
        }];
      });
    },
    async "draft.preview"({ seed, projectId, hostId, environmentId }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const [project, machine] = await Promise.all([
        projectId ? bb.sdk.projects.get({ projectId }) : null,
        (async () => {
          const id = hostId ?? (environmentId ? (await bb.sdk.environments.get({ environmentId })).hostId : null);
          return id ? bb.sdk.hosts.get({ hostId: id }) : null;
        })(),
      ]);
      return { keeper: quests.draftKeeper(seed), project: project?.name ?? null, machine: machine?.name ?? null };
    },
    async "needs.list"(_, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const standings = await quests.standing();
      const working = standings.filter(row => !row.closed && row.keeperActive).length + workersRunning.get()!;
      return { ...projectNeeds(asks.list(), await pendingSettings(settings), standings), standings, working, paused: !!readGlobalPause(db) };
    },
    "room.view"({ questIds }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const quests = questIds ? [...new Set(questIds)].map(id => readQuest(db, id)).filter(quest => quest !== undefined) : listQuests(db);
      return quests.filter(quest => quest.kind !== "home").map(quest => {
        const { questId, state } = quest;
        const ending = state === "closed" ? close.get(questId) : undefined;
        const steps = orderedSteps(readSlot(db, questId)!.threadId).map(({ id, status, owner }) => ({ id, status, owner }));
        return { questId, closedAt: ending?.at ?? null, dropped: !!ending?.dropped, startedBy: record.startedBy(questId), steps };
      });
    },
    "room.tally"({ start, end }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      return roomTally.get(start, end)!;
    },
    async "home.view"({ intakeId }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const { ravenSource, intakeItemsShown } = settings.read();
      const intake = readIntake(db, 0, intakeId ? 1 : intakeItemsShown, intakeId);
      const inbox = { intake, intakeCount: countIntake(db), ravensEnabled: !!ravenSource.trim() };
      const holder = await home.status();
      if (!holder) return { ...inbox, standing: null, asks: [] };
      const [standing] = await quests.standing(holder.questId);
      return { ...inbox, standing, asks: asks.list(holder.questId).sort(compareAsks) };
    },
    "home.intake"({ offset }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const recent = settings.read().intakeItemsShown;
      if (offset >= countIntake(db) - recent) return { rows: [], next: null };
      const { items, nextOffset } = ledgerPage(readIntake(db, recent + offset, LEDGER_PAGE_SIZE + 1), offset, LEDGER_PAGE_SIZE);
      return { rows: items, next: nextOffset };
    },
    async "quest.details"({ questId }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const quest = requireQuest(questId);
      const rows = db.prepare<[QuestId], { threadId: string; name: string; job: WorkerJob; state: string }>(`
        SELECT thread_id AS threadId, name, job, state FROM workers WHERE quest_id = ? ORDER BY state = 'released', rowid`
      ).all(questId);
      const steps = new Map<string, number>();
      for (const [i, { owner, status }] of orderedSteps(readSlot(db, questId)!.threadId).entries()) {
        if (owner && (status === "doing" || !steps.has(owner))) steps.set(owner, i + 1);
      }
      const placements = workerPlacement(bb, settings.read().forgeProfiles);
      const verdicts = new Map(workerVerdicts.all(questId).map(({ threadId, ...verdict }) => [threadId, verdict]));
      const chains = workerChains(db, questId);
      const workers = await Promise.all(rows.map(async ({ state, ...member }) => {
        const { threadId } = member;
        const update = quest.state === "open" && latestStatus(db, questId, threadId);
        const { reports: [latestReport], handoffs } = partyWorkerRecord(db, questId, threadId);
        const chain = chains.get(threadId);
        const row = { ...member, ...(update && { update }), ...(latestReport && { latestReport }),
          ...(handoffs.length && { handoffs }), ...(chain && { chains: chain }) };
        const step = steps.get(threadId) ?? null;
        const verdict = verdicts.get(threadId);
        const lifecycle = cleanupWorker(db, threadId);
        if (state === "released") return { ...row, step, liveness: "Released", ...(verdict && { verdict }),
          ...(lifecycle?.archiveIssue && { retention: "Archive needs attention" }) };
        const thread = await bb.sdk.threads.get({ threadId }).catch((error: unknown) => {
          if (!retiredThread(error)) throw error;
          return undefined;
        });
        const display = thread?.runtime.displayStatus;
        const liveness = !thread || finalFailure(db, threadId) ? "Failed"
          : thread.archivedAt !== null || thread.deletedAt !== null ? "Unavailable"
          : display === "active" || display === "starting" || display === "provisioning" ? "Working"
          : display === "stopping" ? "Stopping" : display === "pending" ? "Waiting" : "Idle";
        const retention = thread && lifecycle && thread.archivedAt === null && thread.deletedAt === null &&
          quests.workerLifecycle.retention(thread, lifecycle);
        const placement = thread && await placements(thread);
        return { ...row, step, liveness, ...(retention && { retention }), ...(verdict && { verdict }), ...(placement && { placement }) };
      }));
      const former = db.prepare<[QuestId], { threadId: string; name: string; successorName: string | null; endedAt: number; reason: string | null }>(`
        SELECT h.thread_id AS threadId, h.name, NULLIF(next.name, h.name) AS successorName, h.ended_at AS endedAt, h.reason
        FROM slot_holders h LEFT JOIN slot_holders next ON next.quest_id = h.quest_id AND next.revision = h.revision + 1
        WHERE h.quest_id = ? AND h.ended_at IS NOT NULL ORDER BY h.revision DESC`).all(questId);
      return { workers, former, ledgerCount: ledgerCounts(db, questId).all,
        dropped: quest.state === "closed" && !!close.get(questId)?.dropped };
    },
    "ledger.search"({ questId, filter, query, offset }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      requireQuest(questId);
      const { rows, ...page } = searchLedger(db, questId, filter, query, offset);
      const format = record.formatter();
      return { ...page, rows: rows.map(row => ({ ...row, question: format(row.question), result: format(row.result) || null })) };
    },
    "ledger.record"({ questId, anchor }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      requireQuest(questId);
      const row = exactLedgerRecord(db, questId, anchor);
      const format = record.formatter();
      return row && { ...row, question: format(row.question), result: format(row.result) || null };
    },
    "quest.decisions"({ questId, offset }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      requireQuest(questId);
      return record.decisions(questId, offset);
    },
    "quest.history"({ questId, through, offset, kind }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      requireQuest(questId);
      return record.history(questId, through, offset, kind);
    },
    "since.groups"({ questId, through, offset }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      if (questId) requireQuest(questId);
      const { groups, ...page } = sinceGroups(db, questId, through, offset);
      const format = record.formatter();
      return { ...page, groups: groups.map(({ buckets, ...group }) => ({
        ...group, title: format(displayName(db, group.questId) ?? null) || "Quest",
        kinds: buckets.map(row => ({ kind: row.kind, count: row.count, unread: row.unread,
          latest: record.presentEvent(row, row.unread > 0) })),
      })) };
    },
    "since.list"({ questId, through, offset, kind, room }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      if (questId) requireQuest(questId);
      const { rows, ...page } = sinceHistory(db, questId, through, offset, kind, room);
      return { ...page, rows: rows.map(row => record.presentEvent(row, row.unread)) };
    },
    "since.markRead"({ questId, through }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      if (questId) requireQuest(questId);
      markLooked(db, questId, through, Date.now());
      bb.rpc.experimental_invalidate([LOOKED_TAG]);
      return {};
    },
    "work.list"(input, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      requireQuest(input.questId);
      return surfaceWorkPage(db, input);
    },
    "wakes.list"({ questId, threadId, offset }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      if (!threadId) return listWakes(db, { questId }, offset, LEDGER_PAGE_SIZE);
      const owner = resolveThreadIdentity(db, threadId);
      if (!owner || owner.job === "descendant" || owner.state === "fenced" || (questId && owner.questId !== questId))
        return { items: [], nextOffset: null };
      return listWakes(db, { questId: owner.questId, ownerThreadId: owner.job === "keeper" ? null : threadId, memberOnly: true }, offset, LEDGER_PAGE_SIZE);
    },
    async "quest.peek"({ questId }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      requireQuest(questId);
      const [standing] = await quests.standing(questId);
      const steps = journal.read(standing.keeper.threadId);
      const first = asks.list(questId).sort(compareAsks)[0];
      const question = first && record.formatter()(first.exact ? first.exact.summary ?? null : first.question);
      return { standing, verified: steps.filter(step => step.status === "verified").length, total: steps.length,
        ask: first ? { id: first.id, question: question || "Review the open ask." } : null };
    },
    async "quest.view"({ questId }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const quest = requireQuest(questId);
      const [standing] = await quests.standing(questId);
      const outcome = record.outcome(questId, quest.state === "closed", standing.keeper.name);
      const takeover = readKeeperTakeover(db, standing.keeper.threadId, false);
      const format = record.formatter();
      const plan = readPlan(db, questId);
      const progress = await quests.completionProgress(questId);
      const sources = new Map(criterionEvidence.all(questId).map(row => [row.id, row]));
      const doneWhen = progress.doneWhen.map(row => {
        const source = sources.get(row.id);
        const evidenceText = row.backing && format(source?.[row.backing.kind] ?? null);
        return { ...row, ...(evidenceText && { evidenceText }) };
      });
      return {
        standing, spend: await spend.view(questId), ...(outcome && { outcome }),
        ...(takeover && { takeover: { line: takeoverWords(takeover.line, takeover.reason), at: takeover.at } }),
        plan: { ...plan, doneWhen: plan.doneWhen.map(row => ({ ...row, text: format(row.text) })),
          notes: plan.notes.map(presentPlanNote), rules: plan.rules.map(row => ({ ...row, text: format(row.text) })) }, progress: { ...progress, doneWhen },
        ledgerCount: ledgerCounts(db, questId).all, ...questWorkSummary(db, questId),
        ...(quest.kind === "outpost" && { outpost: outpostView(db, questId, path => approvedProbe(db, settings.read(), path)) }),
        steps: journalOrder(journal.read(standing.keeper.threadId)).map(({ id, text, parent, status, owner, evidence }) =>
          ({ id, text, parent, status, owner, evidence: [...evidence] })),
        asks: asks.list(questId).sort(compareAsks),
      };
    },
  });
}
