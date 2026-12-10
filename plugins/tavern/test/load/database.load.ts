import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import type { ForgeEvent } from "../../src/core/forge-events.ts";
import type { QuestId } from "../../src/core/ids.ts";
import type { JournalChange } from "../../src/core/journal.ts";
import { parseWake } from "../../src/core/wake.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { registerDecisionNotices } from "../../src/server/decisions.ts";
import { observeFailures } from "../../src/server/events.ts";
import { intake } from "../../src/server/forges/intake.ts";
import { createForgeService } from "../../src/server/forges/state.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { createQuestService } from "../../src/server/quests.ts";
import { createSettingsStore } from "../../src/server/settings/store.ts";
import { createVerdicts } from "../../src/server/verdicts.ts";
import { createWork } from "../../src/server/work.ts";
import { createWorkers } from "../../src/server/workers.ts";
import { createInsights } from "../../src/server/insights.ts";
import { createSpend } from "../../src/server/spend.ts";
import { applyAskAnswer, insertAsk } from "../../src/store/asks.ts";
import { openDatabase, type Database } from "../../src/store/db.ts";
import { watchedItem } from "../../src/store/forge-events.ts";
import { appendHistory } from "../../src/store/history.ts";
import { createJournalStore, type JournalStore } from "../../src/store/journal.ts";
import { putNote } from "../../src/store/notes.ts";
import { insertRaven, routeRaven } from "../../src/store/ravens.ts";
import { createQuest } from "../../src/store/quests.ts";
import { insertVerdict } from "../../src/store/verdicts.ts";
import { enqueueScheduledWake, insertWake } from "../../src/store/wakes.ts";
import { appendStatus, finishStatusTurns } from "../../src/store/status.ts";
import { insertWorker } from "../../src/store/workers.ts";

const DAYS = 21;
const LIMIT_BYTES = 50_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// Peak calendar days from a three-week 0.4 usage sample (creation times, event counts and journal change rows).
const QUESTS_PER_DAY = 9;
const WORKERS_PER_DAY = 32;
const ASKS_PER_DAY = 61;
const REPORTS_PER_DAY = 191;
const PLAN_EDITS_PER_DAY = 35;
const VERDICTS_PER_DAY = 22;
const THREAD_FAILURES_PER_DAY = 12;
const SETTINGS_EDITS_PER_DAY = 30;
const JOURNAL_EDITS_PER_DAY = 1_673;
const HOT_JOURNAL_EDITS = 365; // Peak edits in one thread in one day.
const JOURNALS_PER_DAY = 54; // 1,120 retained journals / 21 days, rounded up.
const REGULAR_JOURNAL_ENTRIES = 8; // 8,489 retained entries / 1,120 journals, rounded up.
const HOT_JOURNAL_ENTRIES = 50; // Stress the full undo window with a broad set of edited entries.
const JOURNAL_ARCHIVES_PER_DAY = 12; // 240 thread archives / 21 days, rounded up.
const LONG_QUEST_ASKS = 180; // Stress the concentration in the busiest quest, in addition to the daily baseline.
const OPEN_QUESTS_AT_END = 3; // One long-running quest and two from the last day.

// Stress assumptions where the old data did not cover the newer features.
const FORGE_EVENTS_PER_PR_HOUR = 3;
const FORGE_HOURS_PER_DAY = 8;
const PRS_PER_QUEST = 1;
const LONG_QUEST_PRS = 2;
const WAKES_PER_QUEST_DAY = 1;
const RAVENS_PER_DAY = 2;
const NOTE_KEYS_PER_WORKER = 3;
const SETTINGS_CARDS_PER_DAY = 1;
const POSTING_WORKERS_PER_DAY = 16;
const STATUS_PER_TURN = 4;

// Round up sampled 0.5 payloads: 306-byte journal evidence, 540-byte ask bodies, 565-byte briefs.
const JOURNAL_EVIDENCE_BYTES = 320;
const JOURNAL_NOTE_BYTES = 160; // Synthetic progress note, in addition to command evidence.
const ASK_BODY_BYTES = 640;
const BRIEF_BYTES = 704;
const REPORT_SUMMARY_BYTES = 500; // 485-byte average historical report text.
const FORGE_CHECKS_PER_BURST = 5;
const FORGE_TEXT_BYTES = 512; // Substantive comments rather than the much smaller sampled check notifications.
const RAVEN_TEXT_BYTES = 280; // Largest sampled 0.5 raven line.

function prose(bytes: number) {
  const sentence = "The sampled records match the expected result. Keep an independent check with the work item. ";
  return sentence.repeat(Math.ceil(bytes / sentence.length)).slice(0, bytes);
}

function editJournal(journal: JournalStore, threadId: string, entries: number, edits: number, questId?: QuestId) {
  const evidence = [{ kind: "command" as const, ref: "npm test", exitCode: 0, detail: prose(JOURNAL_EVIDENCE_BYTES) }];
  const ids: string[] = [];
  for (let i = 0; i < entries; i++) {
    const id = journal.add(threadId, { text: `Check the expected results for input ${i + 1}` }, questId);
    ids.push(id);
    journal.change(threadId, { action: "start", id }, questId);
    journal.change(threadId, { action: "done", id, evidence }, questId);
  }
  const revisit: ((id: string) => Exclude<JournalChange, { action: "add" }>)[] = [
    id => ({ action: "note", id, text: prose(JOURNAL_NOTE_BYTES) }),
    id => ({ action: "reopen", id }),
    id => ({ action: "start", id }),
    id => ({ action: "done", id, evidence }),
  ];
  for (let i = 0; i < edits - 3 * entries; i++) {
    journal.change(threadId, revisit[Math.floor(i / entries) % revisit.length](ids[i % entries]), questId);
  }
}

function fileSizes(path: string) {
  const size = (suffix: string) => statSync(path + suffix, { throwIfNoEntry: false })?.size ?? 0;
  const db = size(""), wal = size("-wal"), shm = size("-shm");
  assert(db > 0, "Expected a real SQLite database file");
  return { db, wal, shm, total: db + wal + shm };
}

function objectSizes(db: Database) {
  type Sizes = { name: string; kind: "table" | "index"; bytes: number }[];
  try {
    return db.prepare(`SELECT d.name, COALESCE(s.type, 'table') AS kind, SUM(d.pgsize) AS bytes
      FROM dbstat d LEFT JOIN sqlite_schema s ON s.name = d.name GROUP BY d.name ORDER BY bytes DESC, d.name`).all() as Sizes;
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("no such table: dbstat")) throw error;
    return null;
  }
}

export async function runDatabaseLoad(days = DAYS, log = false) {
  const started = performance.now();
  const root = mkdtempSync(join(tmpdir(), "tavern-db-load-"));
  let messageSequence = 0;
  const failed = new Set<string>();
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId, dataDir: root });
  const { bb, harness } = host;
  harness.sdk.stub("threads.send", async () => ({ ok: true, delivery: "sent", messageSequence: ++messageSequence }));
  harness.sdk.stub("threads.stop", async () => ({ ok: true }));
  harness.sdk.stub("threads.get", async ({ threadId }) => makeThreadResponse({ id: threadId,
    environmentId: "env_load_fixture", projectId: "proj_load_fixture",
    ...(failed.has(threadId) && { status: "error", runtime: { displayStatus: "error" } }),
  }));
  harness.sdk.stub("threads.queuedMessages.list", async () => []);
  harness.sdk.stub("system.config", async () => ({ primaryHostId: "host_load_fixture" }));
  harness.sdk.stub("environments.get", async () => ({
    isGitRepo: true, path: root, hostId: "host_load_fixture", projectId: "proj_load_fixture",
  }));
  try {
    const db = openDatabase(bb.storage);
    const [{ file }] = db.pragma("database_list") as [{ file: string }];
    assert.equal(db.pragma("journal_mode", { simple: true }), "wal");
    const start = Date.now() + MINUTE;
    let at = start;
    const now = () => at;
    const journal = createJournalStore(db, () => {}, now);
    const settings = createSettingsStore(bb, db, () => {}, () => {}, now);
    const decisions = registerDecisionNotices(bb, db, settings.read);
    const reconcile = observeFailures(bb, db, now);
    const quests = createQuestService(bb, db, TAVERN, journal, settings.read, { routed: async () => {}, result: async () => {} }, now);
    const workers = createWorkers(bb, db, TAVERN, quests, async () => settings.read(), createVerdicts(bb, db, journal), now);
    const work = createWork(bb, db, journal, { ...createForgeService(bb, db), state: async () => ({ state: "open" }) }, settings.read, root, now);
    const sweep = () => sweepOutbox(db, bb.sdk.threads.send, TAVERN, now);
    const signal = new AbortController().signal;
    const startQuest = (key: string) => {
      const threadId = `thr_${key}_keeper`;
      const { questId } = createQuest(db, {
        kind: "quest", title: `Check the sample import ${key}`, mandate: prose(BRIEF_BYTES), keeper: { name: `Keeper ${key}`, threadId },
      }, now());
      appendHistory(db, { questId, at, kind: "quest-started", detail: { threadId } });
      return { questId, threadId };
    };
    let sequence = 0;
    async function watch(quest: ReturnType<typeof startQuest>, count: number) {
      const items = [];
      for (let i = 0; i < count; i++) {
        const item = await work.register(quest.questId, quest.threadId, {
          id: `change-${i + 1}`, title: "Review the sample import", track: "main", forge: "github",
          url: `https://github.com/example/sample/pull/${++sequence}`,
        });
        items.push({ questId: quest.questId, id: item.id });
      }
      return items;
    }
    const long = startQuest("long");
    const longItems = await watch(long, LONG_QUEST_PRS);
    const makeAsk = (quest: ReturnType<typeof startQuest>, label: string) => {
      const ask = insertAsk(db, { ...quest, asker: "Keeper", createdAt: at, version: 1, heldActId: null, defaultAt: null,
        question: `Which check should run for ${label}?`, why: prose(ASK_BODY_BYTES / 2), meanwhile: "The other checks continue.",
        options: [{ label: "Run the sample", detail: prose(ASK_BODY_BYTES / 4) }, { label: "Wait", detail: prose(ASK_BODY_BYTES / 4) }], recommendation: 1,
      });
      applyAskAnswer(db, ask, { by: "user", surface: "card", option: 1, text: "Run the sample", note: "Keep the evidence.", at }, true);
    };

    for (let day = 0; day < days; day++) {
      at = start + day * 24 * HOUR;
      const daily = Array.from({ length: QUESTS_PER_DAY }, (_, i) => startQuest(`day_${day}_quest_${i}`));
      const active = [...daily, long];
      const party = Array.from({ length: WORKERS_PER_DAY }, (_, i) => {
        const { questId, threadId: hiredBy } = active[i % active.length];
        const threadId = `thr_day_${day}_worker_${i}`;
        insertWorker(db, { questId, threadId, name: `Worker ${i}`, job: i < active.length ? "smith" : "warden",
          family: i < active.length ? "maker" : "checker", brief: prose(BRIEF_BYTES),
          hiredAt: at, hiredBy, hiredByRevision: 1, model: i < active.length ? "Maker model" : "Checker model" });
        appendHistory(db, { questId, at, kind: "worker-hired", detail: { threadId } });
        return { questId, threadId, hiredBy };
      });
      // Long turns post at their start and about every ten minutes. Half the workers make
      // a long pass; each Keeper makes one. Keep one silent turn and two Slack statuses a day.
      for (const [i, { threadId, questId }] of [...active, ...party.slice(0, POSTING_WORKERS_PER_DAY)].entries()) {
        const turnId = `turn-${day}`;
        for (let update = 0; update < STATUS_PER_TURN; update++) {
          const automatic = i === 0 && update === 0;
          appendStatus(db, questId, at + update * 10 * MINUTE, { threadId, turnId,
            author: automatic ? "Tavern" : i < active.length ? "Thistle" : "Ash",
            text: automatic ? "Thistle is still working: 10 min" : `Sample ${update + 1} checked. I am moving on to the next regression test.`,
            ...(automatic && { automatic, keeper: "Thistle", waited: 10 }), ...((i === 1 || i === 2) && update === 2 && { slack: "sent" }),
          });
        }
        finishStatusTurns(db, threadId);
      }
      const watched = [...longItems];
      for (const quest of daily) watched.push(...await watch(quest, PRS_PER_QUEST));
      for (let i = 0; i < PLAN_EDITS_PER_DAY; i++) {
        const topic = i < 2 ? (i === 0 ? "decision" : "risk") : null;
        await quests.plan(daily[i % daily.length].threadId, { basedOn: Math.floor(i / daily.length),
          section: topic ? "notes" : "deliverables", id: `${topic ?? "result"}-${i}`, text: `Result ${i}: ${prose(JOURNAL_NOTE_BYTES)}` });
      }
      editJournal(journal, day === 0 ? long.threadId : `thr_hot_journal_${day}`, HOT_JOURNAL_ENTRIES, HOT_JOURNAL_EDITS,
        day === 0 ? long.questId : undefined);
      for (let i = 0, editsLeft = JOURNAL_EDITS_PER_DAY - HOT_JOURNAL_EDITS; i < JOURNALS_PER_DAY - 1; i++) {
        const thread = i < 2 ? party[i] : { threadId: `thr_journal_${day}_${i}`, questId: undefined };
        const edits = Math.floor(editsLeft / (JOURNALS_PER_DAY - 1 - i));
        editJournal(journal, thread.threadId, REGULAR_JOURNAL_ENTRIES, edits, thread.questId);
        editsLeft -= edits;
        if (i >= 2 && i < 2 + JOURNAL_ARCHIVES_PER_DAY) journal.archive(thread.threadId);
      }
      for (let i = 0; i < ASKS_PER_DAY; i++) makeAsk(daily[i % daily.length], `batch ${day}-${i}`);
      for (let i = Math.floor(day * LONG_QUEST_ASKS / days); i < Math.floor((day + 1) * LONG_QUEST_ASKS / days); i++) {
        makeAsk(long, `long checklist item ${i}`);
      }
      for (let i = 0; i < REPORTS_PER_DAY; i++) {
        const { threadId, hiredBy } = party[i % party.length];
        const report = await workers.report(threadId, { status: "done", summary: prose(REPORT_SUMMARY_BYTES) }, signal);
        if (i < 8) await workers.tell(hiredBy, threadId, prose(140), false, i < 4 ? [report.id] : []);
        at += MINUTE;
        await sweep();
      }
      for (let i = 0; i < VERDICTS_PER_DAY; i++) {
        const checker = party[i + active.length];
        const maker = party[i % active.length];
        insertVerdict(db, { id: `verdict-${day}-${i}`, questId: checker.questId, maker: maker.threadId,
          checker: checker.threadId, makerFamily: "maker", checkerFamily: "checker", makerConfirmed: true,
          commit: "a".repeat(40), tree: "b".repeat(40), result: "verified", at, evidence: prose(JOURNAL_EVIDENCE_BYTES) });
      }
      for (const keeper of daily.slice(0, 3)) appendHistory(db, { questId: keeper.questId, at, kind: "keeper-commit",
        detail: { threadId: keeper.threadId, sha: "a".repeat(40) } });
      for (const member of party) {
        for (let i = 0; i < NOTE_KEYS_PER_WORKER; i++) {
          putNote(db, { questId: member.questId, owner: member.threadId, key: `note-${i}`, title: `Sample finding ${i}`, kind: "finding",
            path: join(root, member.threadId, `note-${i}.md`), command: null, externalId: null, url: null, authorThread: member.threadId,
            authorRole: "worker", authorName: "Worker", bytes: BRIEF_BYTES, updated: at, localOnly: 1 });
        }
      }
      for (let i = 0; i < RAVENS_PER_DAY; i++) {
        const raven = insertRaven(db, "fixture", `raven-${day}-${i}`, prose(RAVEN_TEXT_BYTES), {
          origin: "reader", author: "Fixture", typed: true, at, link: null, thread: null, links: [],
        }, at);
        assert(routeRaven(db, raven.id, daily[i].questId));
      }
      for (let i = 0; i < SETTINGS_EDITS_PER_DAY - SETTINGS_CARDS_PER_DAY; i++) {
        await settings.write({ forgeClockSkewSeconds: 6 + (i + day) % 2 }, null);
      }
      for (let i = 0; i < SETTINGS_CARDS_PER_DAY; i++) {
        const { confirmation } = await settings.write({ alwaysAsk: settings.read().alwaysAsk === "merge" ? "credential" : "merge" }, long.threadId);
        assert(confirmation);
        const [card] = await settings.pending(long.threadId);
        await harness.behavior.callRpc("decisions.reportFailure", { kind: "settings", id: confirmation, action: "apply", message: "Fixture review expired." });
        assert((await settings.answer(confirmation, card.version, true)).applied);
        await decisions.settingsOutcome(confirmation);
      }
      const schedule = active.flatMap(({ questId, threadId }) => Array.from({ length: WAKES_PER_QUEST_DAY }, (_, i) => {
        const spec = parseWake({ inMinutes: 1, note: "Recheck the sample import with the latest evidence." }, at, settings.read());
        return insertWake(db, { questId, ownerThreadId: null }, `check-${questId}-${day}-${i}`, spec, threadId, at, settings.read());
      }));
      for (let i = 0; i < FORGE_HOURS_PER_DAY * FORGE_EVENTS_PER_PR_HOUR; i++) {
        at += HOUR / FORGE_EVENTS_PER_PR_HOUR;
        for (const { questId, id } of watched) {
          const item = watchedItem(db, questId, id);
          assert(item);
          const event: ForgeEvent = { v: 1, kind: "comment", id: `comment-${day}-${i}`, change: item.url,
            at: new Date(at).toISOString(), actor: "Reviewer", text: prose(FORGE_TEXT_BYTES) };
          intake(db, item, { cursor: event.id, events: [event] }, false, at, settings.read(), () => at + MINUTE);
        }
        if (i === 0) for (const { id } of schedule) enqueueScheduledWake(db, id, at);
        await sweep();
      }
      const checkItem = watchedItem(db, long.questId, longItems[0].id);
      assert(checkItem);
      const checks: ForgeEvent[] = Array.from({ length: FORGE_CHECKS_PER_BURST }, (_, i) => ({
        v: 1, kind: "check", state: "success", id: `check-${day}-${i}`, change: checkItem.url,
        at: new Date(at).toISOString(), actor: "", head: "a".repeat(40), check: `Check ${i}`,
      }));
      intake(db, checkItem, { cursor: checks.at(-1)!.id, events: checks }, false, at, settings.read(), () => at + MINUTE);
      for (const { threadId } of party.slice(-THREAD_FAILURES_PER_DAY)) {
        failed.add(threadId);
        const thread = await bb.sdk.threads.get({ threadId });
        await harness.behavior.emitThreadEvent("thread.failed", { thread, error: "Fixture worker stopped with a checked error." });
      }
      at += 3 * MINUTE;
      await reconcile();
      await sweep();
      const closing = day === days - 1 ? daily.slice(OPEN_QUESTS_AT_END - 1) : daily;
      for (const { questId } of closing) await quests.close(questId, { summary: "Checks completed.", notDone: "None.", doneWhen: [] });
    }

    const count = (from: string) => db.prepare(`SELECT count(*) FROM ${from}`).pluck().get();
    const undoDepth = db.prepare("SELECT json_array_length(undo) FROM journal WHERE thread_id = ?").pluck().get(long.threadId);
    const rows = {
      quests: count("quests"), openQuests: count("quests WHERE state = 'open'"), workers: count("workers"), asks: count("asks"), reports: count("report_records"),
      tells: count("history WHERE kind = 'worker-told'"), handoffs: count("history WHERE kind = 'handoff'"),
      decisions: count("history WHERE kind = 'decision'"), risks: count("history WHERE kind = 'risk'"), commits: count("history WHERE kind = 'keeper-commit'"),
      longQuestAsks: db.prepare("SELECT count(*) FROM asks WHERE quest_id = ?").pluck().get(long.questId),
      journals: count("journal"), history: count("history"), statuses: count("history WHERE kind = 'status'"), planEdits: count("history WHERE kind = 'plan-changed'"),
      forgeHistory: count("history WHERE kind = 'forge-event'"), workItems: count("work_items"), verdicts: count("verdicts"), outbox: count("outbox"), sent: count("outbox WHERE state = 'sent'"),
      wakes: count("wakes WHERE state = 'done'"), forgeEvents: count("forge_events"), ravens: count("ravens"),
      settings: count("settings_history"), notes: count("member_notes"), threadFailures: count("thread_failures WHERE final = 1"),
      cardFailures: count("decision_failure_reports"), decided: count("settings_decided"), undoDepth,
    };
    harness.sdk.stub("plugins.callRpc", async ({ method, input }) => method === "costs"
      ? { threads: (input as { threadIds: string[] }).threadIds.map(threadId => ({ threadId, cost: 1 })) }
      : { report: { turns: [{ at, cost: 1, models: ["Fixture model"] }] } });
    const spend = createSpend(bb, db, settings.read, () => {}, () => {}, now);
    const insights = createInsights(db, spend.insights, settings.read);
    const insightMs: Record<string, number> = {};
    for (const tab of ["overview", "spend", "activity"] as const) {
      const began = performance.now();
      const view = await insights({ tab, range: "90d", offset: 0 }, at + 1);
      insightMs[tab] = Math.round((performance.now() - began) * 100) / 100;
      assert(view[tab], `The ${tab} tab must load on the peak database`);
    }
    if (log) console.log(JSON.stringify({ insightRange: "90d", insightMs }));
    // PASSIVE reflects ordinary WAL checkpointing: it copies pages back but doesn't truncate the WAL.
    const checkpoint = db.pragma("wal_checkpoint(PASSIVE)");
    const normal = fileSizes(file);
    const sizes = objectSizes(db);
    db.exec("VACUUM");
    db.pragma("wal_checkpoint(TRUNCATE)");
    const vacuumed = fileSizes(file);
    if (log) {
      console.log(JSON.stringify({ days, limitBytes: LIMIT_BYTES, checkpoint, normal, vacuumed, rows, elapsedMs: Math.round(performance.now() - started) }, null, 2));
      if (sizes) {
        console.log("Largest tables (bytes before VACUUM)");
        console.table(sizes.filter(row => row.kind === "table").slice(0, 15));
        console.log("Largest indexes (bytes before VACUUM)");
        console.table(sizes.filter(row => row.kind === "index").slice(0, 10));
      } else console.log("This SQLite build does not expose dbstat; object sizes unavailable.");
    }
    assert(normal.total < LIMIT_BYTES, `Database + WAL + SHM use ${normal.total} bytes; target is under ${LIMIT_BYTES}`);
    assert.equal(rows.quests, days * QUESTS_PER_DAY + 1);
    assert.equal(rows.openQuests, OPEN_QUESTS_AT_END);
    assert.equal(rows.workers, days * WORKERS_PER_DAY);
    assert.equal(rows.reports, days * REPORTS_PER_DAY);
    assert.equal(rows.tells, days * 8);
    assert.equal(rows.handoffs, days * 4);
    assert.equal(rows.decisions, days);
    assert.equal(rows.risks, days);
    assert.equal(rows.commits, days * 3);
    assert.equal(rows.asks, days * ASKS_PER_DAY + LONG_QUEST_ASKS);
    assert.equal(rows.longQuestAsks, LONG_QUEST_ASKS);
    assert.equal(rows.journals, days * JOURNALS_PER_DAY);
    assert.equal(undoDepth, 50);
    assert.equal(rows.statuses, days * (2 * (QUESTS_PER_DAY + 1 + POSTING_WORKERS_PER_DAY) + 2));
    assert.equal(rows.planEdits, days * PLAN_EDITS_PER_DAY);
    assert.equal(rows.workItems, days * QUESTS_PER_DAY * PRS_PER_QUEST + LONG_QUEST_PRS);
    assert.equal(rows.verdicts, days * VERDICTS_PER_DAY);
    assert.equal(rows.wakes, days * (QUESTS_PER_DAY + 1) * WAKES_PER_QUEST_DAY);
    const comments = days * (QUESTS_PER_DAY * PRS_PER_QUEST + LONG_QUEST_PRS) * FORGE_HOURS_PER_DAY * FORGE_EVENTS_PER_PR_HOUR;
    assert.equal(rows.forgeEvents, comments + days * FORGE_CHECKS_PER_BURST);
    assert.equal(rows.forgeHistory, comments + days);
    assert.equal(rows.ravens, days * RAVENS_PER_DAY);
    assert.equal(rows.settings, days * SETTINGS_EDITS_PER_DAY);
    assert.equal(rows.notes, days * WORKERS_PER_DAY * NOTE_KEYS_PER_WORKER);
    assert.equal(rows.threadFailures, days * THREAD_FAILURES_PER_DAY);
    assert.equal(rows.decided, days * SETTINGS_CARDS_PER_DAY);
    assert(Number(rows.cardFailures) > 0);
    assert(Number(rows.sent) > Number(rows.wakes));
  } finally {
    await harness.lifecycle.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}
