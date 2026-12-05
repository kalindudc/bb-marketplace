import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId } from "../core/ids.ts";
import { ledgerPage, LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import type { WorkState } from "../core/work.ts";
import type { WorkerJob } from "../core/jobs.ts";
import { journalOrder } from "../core/journal.ts";
import { compareAsks, projectNeeds } from "../core/needs.ts";
import { LOOKED_TAG, surfacesRpc, type RowIdentity, type SinceRow, type HomeView } from "../core/surfaces-rpc.ts";
import type { Database } from "../store/db.ts";
import type { JournalStore } from "../store/journal.ts";
import { readGlobalPause } from "../store/pause.ts";
import { questProgress } from "../store/progress.ts";
import { readPlan } from "../store/plans.ts";
import { listQuests, readQuest } from "../store/quests.ts";
import { readSlot } from "../store/slots.ts";
import { readIntake } from "../store/ravens.ts";
import { markLooked, sinceHistory } from "../store/looked.ts";
import { ledgerCounts, searchLedger } from "../store/surface-ledger.ts";
import type { Home } from "./home.ts";
import type { Spend } from "./spend.ts";
import type { Asks } from "./asks.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { finalFailure, retiredThread, type QuestService } from "./quests.ts";
import { pendingSettings } from "./settings/rpc.ts";
import type { SettingsStore } from "./settings/store.ts";

function sinceRow(row: ReturnType<typeof sinceHistory>["rows"][number]): SinceRow {
  const detail = JSON.parse(row.detail) as Record<string, unknown>;
  const word = (key: string) => typeof detail[key] === "string" ? detail[key] : undefined;
  const source = { id: row.id, at: row.at, questId: row.questId, title: row.title, threadId: word("threadId") ?? null };
  switch (row.kind) {
    case "quest-closed": {
      const claims = detail.claims as { summary?: string } | undefined;
      return { ...source, label: detail.dropped ? "Dropped" : "Closed", text: claims?.summary ?? row.title };
    }
    case "thread-failed":
    case "delivery-failed":
      return { ...source, label: "Failed", text: word("error") ?? "Delivery failed" };
    case "ask-answered": {
      const answer = detail.answer as { text?: string; surface?: string } | undefined;
      const label = answer?.surface === "timer" ? "Default applied" : answer?.surface === "slack" ? "Answered from Slack" : "Answered in thread";
      const askId = word("askId");
      return { ...source, label, text: row.question ?? answer?.text ?? "Ask answered", ...(askId && { askId }) };
    }
    case "held-act-approved":
    case "held-act-declined":
      return { ...source, label: "Decided alone", text: row.act
        ? `${row.kind === "held-act-approved" ? "Approved" : "Declined"}: ${row.act}` : word("check") ?? "Keeper decision",
        threadId: word("issuer") ?? null, decision: true };
    case "raven":
    case "raven-outcome": {
      const link = row.link && /^https?:\/\//i.test(row.link) && URL.canParse(row.link) ? row.link : null;
      const intakeId = word("id");
      const label = row.kind === "raven" ? "Raven" : detail.action === "aside" ? "Raven set aside" : "Raven routed";
      return { ...source, label, text: word("text") ?? row.ravenText ?? label,
        ...(link && { link }), ...(intakeId && { intakeId }) };
    }
    case "keeper-replaced": {
      const line = word("line"), reason = word("reason");
      return { ...source, label: "Keeper replaced", text: line && reason ? `${line}: ${reason}` : reason ?? row.title,
        threadId: word("oldThreadId") ?? null };
    }
    case "worker-report": {
      const verdict = detail.verdict as { result?: string } | undefined;
      return { ...source, label: verdict?.result === "verified" ? "Warden verified" : "Warden rejected", text: word("summary") ?? row.title };
    }
    case "plan-changed":
      return { ...source, label: "Plan changed", text: word("reason") ?? row.title };
    default:
      return { ...source, label: "Started", text: row.title };
  }
}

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
  const close = db.prepare<[QuestId], { at: number; dropped: number }>(`
    SELECT at, COALESCE(json_extract(detail, '$.dropped'), 0) AS dropped
    FROM history WHERE quest_id = ? AND kind = 'quest-closed' ORDER BY id DESC LIMIT 1`);
  const workCount = db.prepare<[QuestId], number>("SELECT COUNT(*) FROM work_items WHERE quest_id = ?").pluck();
  const workRows = db.prepare<[QuestId, number, number], { id: string; title: string; track: string; state: WorkState }>(`
    SELECT id, title, track, state FROM work_items WHERE quest_id = ?
    ORDER BY state IN ('changes-requested', 'approved', 'deploy-failed') DESC, updated_at DESC, rowid DESC LIMIT ? OFFSET ?
  `);
  const orderedSteps = (threadId: string) => journalOrder(journal.read(threadId));

  bb.rpc.register(surfacesRpc, {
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
    async "needs.list"(_, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const standings = await quests.standing();
      return { ...projectNeeds(asks.list(), await pendingSettings(settings), standings), standings, paused: !!readGlobalPause(db) };
    },
    "room.view"(_, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      return listQuests(db).filter(quest => quest.kind !== "home").map(quest => {
        const { questId, state } = quest;
        const ending = state === "closed" ? close.get(questId) : undefined;
        const steps = orderedSteps(readSlot(db, questId)!.threadId).map(({ id, status }) => ({ id, status }));
        return { questId, closedAt: ending?.at ?? null, dropped: !!ending?.dropped, steps };
      });
    },
    async "home.view"({ offset = 0, intakeId }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const holder = await home.status();
      if (!holder) return { standing: null, asks: [], intake: [], next: null };
      const [standing] = await quests.standing(holder.questId);
      const intake: HomeView["intake"] = readIntake(db, offset, LEDGER_PAGE_SIZE + 1, intakeId);
      return { standing, asks: asks.list(holder.questId).sort(compareAsks), intake: intake.slice(0, LEDGER_PAGE_SIZE),
        next: intake.length > LEDGER_PAGE_SIZE ? offset + LEDGER_PAGE_SIZE : null };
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
      const workers = await Promise.all(rows.map(async ({ state, ...row }) => {
        const { threadId } = row;
        const step = steps.get(threadId) ?? null;
        if (state === "released") return { ...row, step, liveness: "Released" };
        const thread = await bb.sdk.threads.get({ threadId }).catch((error: unknown) => {
          if (!retiredThread(error)) throw error;
          return undefined;
        });
        const display = thread?.runtime.displayStatus;
        const liveness = !thread || finalFailure(db, threadId) ? "Failed"
          : thread.archivedAt !== null || thread.deletedAt !== null ? "Unavailable"
          : display === "active" || display === "starting" || display === "provisioning" ? "Working"
          : display === "stopping" ? "Stopping" : display === "pending" ? "Waiting" : "Idle";
        return { ...row, step, liveness };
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
      return searchLedger(db, questId, filter, query, offset);
    },
    "since.list"({ questId, through, offset }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      if (questId) requireQuest(questId);
      const { rows, ...page } = sinceHistory(db, questId, through, offset);
      return { ...page, rows: rows.map(sinceRow) };
    },
    "since.markRead"({ questId, through }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      if (questId) requireQuest(questId);
      markLooked(db, questId, through, Date.now());
      bb.rpc.experimental_invalidate([LOOKED_TAG]);
      return {};
    },
    "quest.work"({ questId, offset }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      requireQuest(questId);
      return ledgerPage(workRows.all(questId, LEDGER_PAGE_SIZE + 1, offset), offset, LEDGER_PAGE_SIZE);
    },
    async "quest.view"({ questId }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const [standing] = await quests.standing(questId);
      return {
        standing, spend: await spend.view(questId), plan: readPlan(db, questId), progress: questProgress(db, journal, questId),
        ledgerCount: ledgerCounts(db, questId).all, workCount: workCount.get(questId)!,
        steps: journalOrder(journal.read(standing.keeper.threadId)).map(({ id, text, parent, status, evidence }) =>
          ({ id, text, parent, status, evidence: [...evidence] })),
        asks: asks.list(questId).sort(compareAsks),
      };
    },
  });
}
