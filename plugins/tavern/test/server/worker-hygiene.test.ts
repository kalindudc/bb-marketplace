import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { defaultSettings } from "../../src/core/settings.ts";
import { workerRetention } from "../../src/core/worker-retention.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { intake } from "../../src/server/forges/intake.ts";
import { createQuestService } from "../../src/server/quests.ts";
import { createSpend } from "../../src/server/spend.ts";
import { createWorkerLifecycle } from "../../src/server/worker-hygiene.ts";
import { createWorkers } from "../../src/server/workers.ts";
import { insertAsk } from "../../src/store/asks.ts";
import { openDatabase } from "../../src/store/db.ts";
import { appendHistory, readHistory } from "../../src/store/history.ts";
import { createJournalStore } from "../../src/store/journal.ts";
import { createQuest } from "../../src/store/quests.ts";
import { watchedItem } from "../../src/store/forge-events.ts";
import { insertVerdict } from "../../src/store/verdicts.ts";
import { insertWake } from "../../src/store/wakes.ts";
import { cleanupWorker } from "../../src/store/worker-hygiene.ts";
import { insertWorker, markWorkerReported, readWorker, releaseWorker } from "../../src/store/workers.ts";

const minute = 60_000;
const disposals: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of disposals.splice(0)) await dispose(); });

const finished = { reported: true };
it.each([
  [{ running: true }, "Running"], [{ queued: true }, "Input queued"], [{ standing: true }, "Standing worker"],
  [{ watch: true }, "Watch scheduled"], [{ work: "PR in review" }, "PR in review"], [{ work: "Deploy pending" }, "Deploy pending"],
  [{ recheck: true }, "Re-check due"], [{ verdictDue: true }, "Verdict not reported"], [{ ask: true }, "Open ask"],
  [{ held: true }, "Act awaiting approval"], [{ reported: false }, "Report still needed"],
  [{ keep: { reason: "Next fix", until: 61 * minute } }, "Kept: Next fix (1 h left)"],
  [{ keep: { reason: "Next fix", until: minute } }, null],
])("uses the same retention rule for %j", (inputs, reason) => {
  expect(workerRetention({ ...finished, ...inputs }, minute)).toBe(reason);
});

function setup({ placed = false, reported = true, job = "smith" as "smith" | "warden" | "wanderer", round = false } = {}) {
  let at = 1;
  const worker = makeThreadResponse({ id: "thr_worker", projectId: "proj_fixture", status: "idle", runtime: { displayStatus: "idle" },
    environmentId: "env_worker", archivedAt: null });
  const keeper = makeThreadResponse({ id: "thr_keeper", status: "idle", runtime: { displayStatus: "idle" } });
  const send = vi.fn(async () => ({ delivery: "queued" as const }));
  const archive = vi.fn(async () => { worker.archivedAt = at; return { ok: true as const, archivedThreadIds: [worker.id] }; });
  const stop = vi.fn(async () => ({} as never));
  const cascade = vi.fn(async () => ({ threads: [{ threadId: worker.id, cascadeThreadIds: [] as string[] }] }));
  const notice = vi.fn();
  const host = vi.fn(async () => ({ status: "dirty" } as never));
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, experimental_callHostRpc: host, sdk: {
    threads: { get: async ({ threadId }) => threadId === worker.id ? { ...worker, runtime: { ...worker.runtime } } : keeper,
      send, stop, archive, experimental_listCascade: cascade,
      experimental_listDescendants: async () => ({ threads: [{ threadId: worker.id, descendantIds: [] }] }) },
    environments: { get: async () => ({ path: "/fixture", projectId: worker.projectId, hostId: "fixture", isGitRepo: true }) as never },
  } });
  disposals.push(() => harness.lifecycle.dispose());
  const db = openDatabase(bb.storage);
  const { questId } = createQuest(db, { kind: round ? "outpost" : "quest", title: "Example", mandate: "Test",
    keeper: { threadId: keeper.id, name: "Ash" } }, at);
  insertWorker(db, { threadId: worker.id, questId, name: "Rowan", job, family: "fixture", brief: "Read",
    ...(placed && { placementRule: "fixture" }), ...(round && { roundIntervalMs: 5 * minute }) });
  if (reported) {
    markWorkerReported(db, worker.id);
    appendHistory(db, { questId, kind: "worker-report", at, detail: { threadId: worker.id, status: "done" } });
  }
  const now = () => at;
  const config = () => ({ ...defaultSettings(), workerGraceMinutes: 1, workerKeepMinutes: 2 });
  const spend = createSpend(bb, db, config, () => {}, () => {}, now);
  const lifecycle = createWorkerLifecycle(bb, db, config, now, notice, undefined, spend.workerCost);
  const quests = createQuestService(bb, db, TAVERN, createJournalStore(db, () => {}), config,
    { routed: async () => {}, result: async () => {} }, now, undefined, undefined, undefined, undefined, lifecycle);
  return { bb, harness, db, questId, worker, keeper, send, archive, stop, cascade, notice, host, lifecycle, quests, now, config,
    reason: () => lifecycle.retention(worker, cleanupWorker(db, worker.id)!),
    advance: (minutes: number) => { at += minutes * minute; },
    state: () => readWorker(db, worker.id)?.state,
    sweep: async () => { await lifecycle.sweep(); await sweepOutbox(db, bb.sdk.threads.send, TAVERN, now); },
    history: () => readHistory(db, questId, 30) };
}

it.each([true, false])("records why a worker ended once (reported: %s)", async reported => {
  const f = setup({ reported });
  const workers = createWorkers(f.bb, f.db, TAVERN, f.quests, async () => f.config(), {} as never, f.now);
  for (let i = 0; i < 2; i++) await workers.release(f.keeper.id, f.worker.id, "No more changes for this worker.");
  expect(f.db.prepare("SELECT ended_reason AS reason, release_note AS note, cost_at_end AS cost FROM workers WHERE thread_id = ?").get(f.worker.id))
    .toEqual({ reason: reported ? "reported" : "unreported", note: "No more changes for this worker.", cost: null });
  expect(f.history().filter(({ kind }) => kind === "worker-released")).toHaveLength(1);
});

it.each(["superseded", "replaced"] as const)("uses the observed work lineage for %s and records spend", async reason => {
  const f = setup({ job: "warden" });
  const { db, questId, worker, keeper } = f;
  const first = "a".repeat(40), next = "b".repeat(40);
  const readCost = vi.fn(async () => ({ threads: [{ threadId: worker.id, cost: 1.25 }] }));
  f.harness.sdk.stub("plugins.callRpc", readCost);
  db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, state, updated_at)
    VALUES (?, 'pull', 'pr', 'Pull', 'main', 'in-review', 1)`).run(questId);
  db.prepare(`INSERT INTO forge_events (quest_id, item, event_id, kind, observed_at, at, actor, summary, text, woke, change_head)
    VALUES (?, 'pull', 'moved', 'state', 2, 2, '', '', '', 0, ?)`).run(questId, next);
  const check = { questId, workItem: "pull", checker: worker.id, maker: keeper.id, checkerFamily: "gpt", makerFamily: "other",
    makerConfirmed: true, result: "rejected" as const, evidence: "Checked", tree: first };
  insertVerdict(db, { ...check, id: "first", commit: first });
  if (reason === "replaced") insertVerdict(db, { ...check, id: "second", checker: "thr_replacement", commit: next, supersedes: "first" });
  await f.lifecycle.release(worker.id);
  expect(readCost).toHaveBeenCalledTimes(1);
  expect(db.prepare("SELECT ended_reason AS reason, cost_at_end AS cost FROM workers WHERE thread_id = ?").get(worker.id))
    .toEqual({ reason, cost: 1.25 });
});

it("records an external archive once without asking BB to stop or archive again", async () => {
  const f = setup({ reported: false });
  f.worker.archivedAt = f.now();
  await f.lifecycle.observeArchive(f.worker.id);
  await f.lifecycle.observeArchive(f.worker.id);
  expect(f.state()).toBe("released");
  expect(f.history().filter(({ kind }) => kind === "worker-released")).toHaveLength(1);
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.archive).not.toHaveBeenCalled();
});

it("sends one silent steer and archives once after the grace period", async () => {
  const f = setup();
  await f.sweep();
  await f.sweep();
  expect(f.send).toHaveBeenCalledExactlyOnceWith({ threadId: f.keeper.id, mode: "steer-if-active", input: [
    { type: "text", mentions: [], visibility: "agent-only", text: expect.stringContaining("Rowan finished and nothing keeps it") },
  ] });
  expect(f.archive).not.toHaveBeenCalled();
  f.advance(1);
  await Promise.all([f.sweep(), f.sweep()]);
  await f.sweep();
  expect(f.archive).toHaveBeenCalledExactlyOnceWith({ threadId: f.worker.id });
  expect(f.state()).toBe("released");
  expect(f.history().filter(({ kind }) => kind === "worker-archived")).toMatchObject([
    { detail: { text: "Tavern archived Rowan (finished, nothing kept it)." } },
  ]);
});

it("starts the grace period when the outbox delivers the steer, not when it is queued", async () => {
  const f = setup();
  await f.lifecycle.sweep();
  f.advance(2);
  await f.lifecycle.sweep();
  expect(f.archive).not.toHaveBeenCalled();
  await f.sweep();
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.archive).not.toHaveBeenCalled();
  f.advance(1);
  await f.sweep();
  expect(f.archive).toHaveBeenCalledOnce();
});

it("gives an explicitly kept worker the grace period only after the keep expires", async () => {
  const f = setup();
  expect(f.lifecycle.keep(f.worker.id, "next fix")).toMatchObject({ until: f.now() + 2 * minute });
  f.advance(1);
  await f.sweep();
  expect(f.send).not.toHaveBeenCalled();
  f.advance(1);
  await f.sweep();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.archive).not.toHaveBeenCalled();
  f.advance(1);
  await f.sweep();
  expect(f.archive).toHaveBeenCalledOnce();
});

it("never archives running or queued workers even after explicit release", async () => {
  const f = setup();
  await f.sweep();
  f.advance(1);
  f.worker.runtime.displayStatus = "active";
  await f.sweep();
  expect(f.state()).toBe("active");
  await f.lifecycle.release(f.worker.id);
  expect(f.stop).toHaveBeenCalledOnce();
  await f.sweep();
  expect(f.archive).not.toHaveBeenCalled();
  f.worker.runtime.displayStatus = "idle";
  f.worker.queuedMessageCount = 1;
  await f.sweep();
  expect(f.archive).not.toHaveBeenCalled();
  f.worker.queuedMessageCount = 0;
  await f.sweep();
  expect(f.archive).toHaveBeenCalledOnce();
});

it("keeps a dirty placed checkout, tells the Keeper and the user once, and archives when clean", async () => {
  const f = setup({ placed: true });
  await f.sweep();
  f.advance(1);
  await f.sweep();
  await f.sweep();
  expect(f.state()).toBe("active");
  expect(f.archive).not.toHaveBeenCalled();
  expect(f.notice).toHaveBeenCalledExactlyOnceWith(f.worker.id, expect.stringContaining("Rowan has uncommitted changes"));
  expect(f.send.mock.calls).toHaveLength(2);
  expect(f.history().filter(({ kind }) => kind === "worker-archive-blocked")).toHaveLength(1);
  f.host.mockResolvedValue({ status: "clean", tree: "a".repeat(40) } as never);
  f.advance(1);
  await f.sweep();
  expect(f.archive).toHaveBeenCalledOnce();
});

it("does not archive through BB's cascade when another thread would be affected", async () => {
  const f = setup();
  f.cascade.mockResolvedValue({ threads: [{ threadId: f.worker.id, cascadeThreadIds: [f.keeper.id] }] });
  await f.sweep();
  f.advance(1);
  await f.sweep();
  expect(f.state()).toBe("active");
  expect(f.archive).not.toHaveBeenCalled();
  expect(f.notice).toHaveBeenCalledWith(f.worker.id, expect.stringContaining("related threads"));
});

it("backfills released workers without stopping a running legacy thread", async () => {
  const f = setup();
  releaseWorker(f.db, f.questId, f.worker.id, f.now());
  f.worker.status = "active";
  await f.quests.drop(f.questId, "Superseded");
  await f.sweep();
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.archive).not.toHaveBeenCalled();
  f.worker.status = "idle";
  await f.sweep();
  expect(f.archive).toHaveBeenCalledOnce();
  expect(f.send).not.toHaveBeenCalled();
});

it("does not archive a worker that starts running while the release checks are in flight", async () => {
  const f = setup();
  await f.sweep();
  f.advance(1);
  f.cascade.mockImplementationOnce(async () => {
    f.worker.runtime.displayStatus = "active";
    return { threads: [{ threadId: f.worker.id, cascadeThreadIds: [] }] };
  });
  await f.sweep();
  expect(f.state()).toBe("active");
  expect(f.archive).not.toHaveBeenCalled();
});

it("reads standing rounds, Wanderer watches, open asks and work ownership from the stores", async () => {
  const outpost = setup({ round: true });
  expect(await outpost.reason()).toBe("Standing worker");
  await outpost.sweep();
  expect(outpost.send).not.toHaveBeenCalled();

  const f = setup({ job: "wanderer" });
  const { db, questId, worker } = f;
  insertWake(db, { questId, ownerThreadId: worker.id }, "watch", { kind: "once", nextAt: f.now() + minute,
    intervalMs: null, deadline: null, remaining: null, condition: null, note: "Check the service" }, worker.id, f.now(), f.config());
  expect(await f.reason()).toBe("Watch scheduled");
  db.prepare("UPDATE wakes SET state = 'done'").run();
  insertAsk(db, { questId, threadId: worker.id, asker: "Rowan", question: "Which service?", why: "Two candidates",
    meanwhile: "Wait for the answer", options: [{ label: "Test", detail: "Check it" }], recommendation: 1, defaultAt: null,
    heldActId: null, version: 1, createdAt: f.now() });
  expect(await f.reason()).toBe("Open ask");
  db.prepare("UPDATE asks SET withdrawn_reason = 'settled'").run();
  db.prepare(`INSERT INTO held_acts (id, quest_id, actor_thread_id, kind, exact_act, target, approver, state)
    VALUES ('hold', ?, ?, 'send', '{}', 'fixture', 'keeper', 'waiting')`).run(questId, worker.id);
  expect(await f.reason()).toBe("Act awaiting approval");
  db.prepare("UPDATE held_acts SET state = 'expired'").run();
  db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, owner_thread_id, state, updated_at)
    VALUES (?, 'pull', 'pr', 'Pull', 'main', ?, 'in-review', 1), (?, 'ship', 'deploy', 'Ship', 'main', ?, 'queued', 1)`)
    .run(questId, worker.id, questId, worker.id);
  expect(await f.reason()).toBe("PR in review");
  db.prepare("UPDATE work_items SET state = 'merged' WHERE id = 'pull'").run();
  expect(await f.reason()).toBe("Deploy pending");
  db.prepare("UPDATE work_items SET state = 'deployed' WHERE id = 'ship'").run();
  expect(await f.reason()).toBe("Finished");
});

it("retains the Warden for an unreported verdict, a moved PR head, or a Keeper's re-check request", async () => {
  const f = setup({ job: "warden" });
  const { db, questId, keeper, worker } = f;
  expect(await f.reason()).toBe("Verdict not reported");
  const url = "https://github.com/example/repo/pull/2";
  db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, forge, url, state, updated_at)
    VALUES (?, 'pull', 'pr', 'Pull', 'main', 'github', ?, 'in-review', 1)`).run(questId, url);
  const first = "a".repeat(40), next = "b".repeat(40);
  const observe = (head: string) => intake(db, watchedItem(db, questId, "pull")!, { cursor: head,
    events: [{ v: 1, change: url, id: head, at: new Date(f.now()).toISOString(), actor: "", kind: "state", state: "open", head }] },
    true, f.now(), f.config(), () => f.now() + minute);
  const verdict = (id: string, commit: string) => ({ id, questId, commit, checker: worker.id, maker: keeper.id,
    checkerFamily: "fixture", makerFamily: "other", result: "verified" as const, evidence: "Checked", makerConfirmed: true, tree: first });
  observe(first);
  insertVerdict(db, verdict("v1", first));
  expect(await f.reason()).toBe("Finished");
  f.advance(1);
  observe(next);
  expect(await f.reason()).toBe("Re-check due");
  insertVerdict(db, verdict("v2", next));
  expect(await f.reason()).toBe("Finished");
  const workers = createWorkers(f.bb, db, TAVERN, f.quests, async () => f.config(), {
    verify: async () => ({}) as never,
    record: () => {
      const row = { ...verdict("v3", next), id: "00000000-0000-0000-0000-000000000003" as const,
        at: f.now(), workItem: undefined, supersedes: undefined, independence: "independent" };
      insertVerdict(db, row);
      return row;
    },
  }, f.now);
  await workers.tell(keeper.id, worker.id, "Please recheck the same commit.", true);
  db.prepare("UPDATE outbox SET state = 'sent'").run();
  expect(await f.reason()).toBe("Re-check due");
  await workers.report(worker.id, { status: "done", summary: "Checked", evidence: "Tests passed",
    verdict: { result: "verified", commit: next, maker: keeper.id } }, new AbortController().signal);
  expect(await f.reason()).toBe("Finished");
});

it.each([false, true])("archives workers, never the Keeper, on closing or dropping (%s)", async dropped => {
  const f = setup({ reported: false });
  f.lifecycle.keep(f.worker.id, "next round");
  if (dropped) await f.quests.drop(f.questId, "No longer needed");
  else await f.quests.close(f.questId, { summary: "Done", notDone: "None", doneWhen: [] });
  expect(f.state()).toBe("released");
  expect(f.db.prepare("SELECT ended_reason FROM workers WHERE thread_id = ?").pluck().get(f.worker.id)).toBe("quest-closed");
  expect(f.archive).toHaveBeenCalledExactlyOnceWith({ threadId: f.worker.id });
  await f.sweep();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.archive).toHaveBeenCalledTimes(1);
});
