import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultSettings } from "../../src/core/settings.ts";
import { writeGuardPolicy } from "../../src/guard/policy-file.ts";
import tavernGuard, { type ToolCallHook } from "../../adapters/pi/extension.ts";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { TAVERN, TAVERN_LAB } from "../../src/plugin-id.ts";
import { createAsks } from "../../src/server/asks.ts";
import { createDispatchHandler } from "../../src/server/dispatch.ts";
import { createAuthority } from "../../src/server/guard/route.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { registerTavern } from "../../server.ts";
import { countOpenAsks } from "../../src/store/ledger.ts";
import { createQuest } from "../../src/store/quests.ts";
import { replaceKeeper } from "../../src/store/slots.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { scratchRepo } from "../fixtures/scratch.ts";

const worker = "thr_worker", keeper = "thr_keeper";
const prodA = "kubectl --context production-east apply -f a.yaml";
const prodB = "kubectl --context production-east apply -f b.yaml";
const draft = {
  question: "Which fixture?", why: "You own it.", meanwhile: "Keep working.",
  options: [{ label: "Alpha", detail: "Old." }, { label: "Beta", detail: "New." }], recommendation: 1,
};

let f: ReturnType<typeof setup>;
function setup() {
  const root = mkdtempSync(join(tmpdir(), "r262-asks-"));
  const repo = scratchRepo(root), dataDir = join(root, "tavern");
  writeGuardPolicy(dataDir, defaultSettings());
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(host.bb, TAVERN);
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  // No home quest: a Keeper's own production act and an escalation both go to the user.
  const quest = createQuest(db, { kind: "quest", shortName: "work", title: "Work", mandate: "Check", keeper: { name: "Keeper", threadId: keeper } }, now);
  insertWorker(db, { threadId: worker, questId: quest.questId, job: "smith", name: "Worker", family: "test", brief: "Work" });
  const authority = createAuthority({ db, dataDir, identity: TAVERN_LAB, alwaysAsk: () => "production, credential",
    changed: () => {}, opened: () => {}, warn: () => {} });
  const asks = createAsks(db, () => {});
  const dispatch = createDispatchHandler(db, () => null, Date.now, (e) => { throw e; }, undefined, authority.reply, asks.reply);
  function tell(threadId: string, id: string, text: string, at = Date.now(), batched = false) {
    const row = makeQueueEntry({ id, threadId, initiator: "user", senderThreadId: null, origin: null, originPluginId: null,
      createdAt: at, content: [{ type: "text", text, mentions: [] }] });
    return dispatch(makeMessageDispatchHookContext({ thread: makeThreadResponse({ id: threadId }), queuedMessages: batched ? [makeQueueEntry({ id: "other", threadId }), row] : [row] }));
  }
  function hold(actor: string, command: string) {
    const dir = grantDirectory(dataDir, actor);
    let hook: ToolCallHook | undefined;
    tavernGuard({ on: (name, cb) => { if (name === "tool_call") hook = cb as ToolCallHook; } }, TAVERN_LAB, { ...repo.env, BB_THREAD_ID: actor, TAVERN_LAB_GUARD: dir });
    const output = hook!({ toolName: "bash", input: { command } }, { cwd: repo.cwd });
    if (output instanceof Promise) throw new Error("This fixture does not configure the work guard RPC.");
    expect(output?.block).toBe(true);
    const record = readGuardRecords(dir).at(-1)!;
    return authority.request(actor, record.match.act.digest);
  }
  return { root, host, db, quest, authority, asks, tell, hold, now, dispatch };
}
beforeEach(() => { f = setup(); });
afterEach(async () => { await f.host.harness.lifecycle.dispose(); rmSync(f.root, { recursive: true, force: true }); vi.restoreAllMocks(); });

it("withdraws plain asks at close, removes them from list and CLI and cancels defaults", async () => {
  const { db, quest, asks, now, host } = f;
  const ask = asks.create(keeper, { ...draft, defaultAt: now + 1_000 });
  host.harness.sdk.stub("threads.get", async ({ threadId }) => makeThreadResponse({ id: threadId }));
  host.harness.sdk.stub("threads.stop", async () => ({ ok: true }) as never);
  host.harness.sdk.stub("threads.experimental_listCascade", async () => ({ threads: [{ threadId: worker, cascadeThreadIds: [] }] }));
  host.harness.sdk.stub("threads.experimental_listDescendants", async () => ({ threads: [{ threadId: worker, descendantIds: [] }] }));
  host.harness.sdk.stub("threads.archive", async ({ threadId }) => ({ ok: true, archivedThreadIds: [threadId] }));
  await host.harness.behavior.callRpc("quest.close", { questId: quest.questId, summary: "Done", doneWhen: [], notDone: "Nothing" });
  expect(asks.get(ask.id)).toMatchObject({ status: "withdrawn", withdrawnReason: "The quest closed" });
  expect(await host.harness.behavior.callRpc("ask.list", {})).toEqual([]);
  expect((await host.harness.behavior.runCli(["asks"])).stdout).not.toContain(ask.id);
  expect(host.harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(1);
  expect(db.prepare("SELECT state FROM workers WHERE thread_id = ?").pluck().get(worker)).toBe("released");
  await expect(host.harness.behavior.callAgentTool("tavern_tell", { threadId: worker, message: "Follow up" }, { threadId: keeper })).rejects.toThrow(/closed/);
  expect(db.prepare("SELECT COUNT(*) FROM outbox WHERE kind = 'ask-default'").pluck().get()).toBe(0);
});

it("refuses a Keeper draft field over the current UTF-8 byte limit instead of clipping it", async () => {
  const { host } = f;
  await host.harness.behavior.runCli(["settings", "set", "askTextBytes=100"]);
  const call = (detail: string) => host.harness.behavior.callAgentTool("tavern_ask", { action: "ask", draft: {
    ...draft, question: "éééééé", options: [{ label: "Short", detail }],
  } }, { threadId: keeper });
  await expect(call("é".repeat(51))).rejects.toThrow(/Shorten each ask field to 100 bytes/);
  expect(await host.harness.behavior.callRpc("ask.list", {})).toEqual([]);
  await call("Fits");
  expect(await host.harness.behavior.callRpc("ask.list", {})).toMatchObject([{ question: "éééééé", options: [{ detail: "Fits" }] }]);
});

it("does not apply or list a legacy open ask on a closed quest", async () => {
  const { db, quest, asks, now } = f;
  const ask = asks.create(keeper, { ...draft, defaultAt: now + 1_000 });
  db.prepare("UPDATE quests SET state = 'closed' WHERE quest_id = ?").run(quest.questId);
  expect(asks.list()).toEqual([]);
  expect(countOpenAsks(db, quest.questId)).toBe(0);
  const late = createAsks(db, () => {}, () => now + 1_000);
  late.sweepDefaults();
  expect(late.get(ask.id)?.answer).toBeNull();
  const sent: string[] = [];
  await sweepOutbox(db, async (input) => { sent.push(input.threadId); return {} as never; }, TAVERN, () => now + 1_000);
  expect(sent).toEqual([]);
});

it("counts and lists a held act waiting behind an open card without opening it early", () => {
  const { hold, asks, db, quest, authority } = f;
  const first = hold(keeper, prodA);
  const second = hold(keeper, prodB);
  expect(countOpenAsks(db, quest.questId)).toBe(2);
  const [a, b] = asks.list();
  expect(a.exact?.command).toBe(prodA);
  expect(b.exact?.command).toBe(prodB);
  expect(asks.heldCard(keeper)?.id).toBe(a.id);
  expect(b.exact?.canReply).toBe(false);
  expect(asks.list().map((ask) => ask.id)).toEqual([a.id, b.id]);
  expect(authority.card(keeper)?.id).toBe(first.id);
  authority.answerAsk(a.id, a.version, "decline");
  authority.sweep();
  expect(authority.card(keeper)?.id).toBe(second.id);
  expect(asks.heldCard(keeper)?.id).toBe(b.id);
  expect(asks.list().map((ask) => ask.id)).toEqual([b.id]);
});

it("a tagged thread answer never answers or approves an exact-act ask", () => {
  const { hold, asks, tell, db } = f;
  const held = hold(keeper, prodA);
  const [ask] = asks.list();
  vi.mocked(Date.now).mockReturnValue(f.now + 10);
  expect(tell(keeper, "tagged", `answer ${ask.id} v1 option 1: yes run it`)).toMatchObject({ action: "reject" });
  expect(db.prepare("SELECT state FROM held_acts WHERE id = ?").pluck().get(held.id)).toBe("waiting");
  expect(asks.get(ask.id)?.status).toBe("open");
});

it("a tagged answer older than the ask is refused (pins asks.ts createdAt check)", () => {
  const { asks, tell, now } = f;
  const ask = asks.create(keeper, draft);
  expect(tell(keeper, "old", `answer ${ask.id} v1 option 2: note`, now - 1)).toMatchObject({ action: "reject" });
  expect(asks.get(ask.id)?.status).toBe("open");
});

it("after a Keeper change the held ask is withdrawn, v1's button is refused and v2 runs once", async () => {
  const { hold, asks, authority, db, quest } = f;
  const held = hold(worker, prodA);
  const [v1] = asks.list();
  expect(v1.threadId).toBe(keeper);
  replaceKeeper(db, quest.questId, 1, "thr_keeper2", "Replacement", Date.now());
  authority.sweep();
  const [v2] = asks.list();
  expect(v2).toMatchObject({ threadId: "thr_keeper2", version: 2 });
  expect(asks.get(v1.id)).toMatchObject({ status: "withdrawn", replacedBy: v2.id });
  expect(() => authority.answerAsk(v1.id, 1, "approve")).toThrow(/withdrawn/);
  authority.answerAsk(v2.id, 2, "approve");
  expect(db.prepare("SELECT state FROM held_acts WHERE id = ?").pluck().get(held.id)).toBe("approved");
});

it.each([false, true])("shows a clear refusal for a tagged worker answer (batched: %s)", (batched) => {
  const { asks, tell } = f;
  const ask = asks.create(keeper, draft);
  const result = tell(worker, "w", `answer ${ask.id} v1 option 1: ok`, Date.now(), batched);
  expect(result).toEqual(batched ? { action: "proceed" } : {
    action: "reject", message: "Answer this ask in its Keeper's thread.",
  });
});

it("keeps a valid tagged answer and sends exactly one separate line for the refused answer", async () => {
  const { asks, db, dispatch, now } = f;
  const good = asks.create(keeper, draft), bad = asks.create(keeper, draft);
  const row = (id: string, text: string) => makeQueueEntry({ id, threadId: keeper, initiator: "user", senderThreadId: null,
    originPluginId: null, createdAt: now, content: [{ type: "text", text, mentions: [] }] });
  const rows = [row("bad", `answer ${bad.id} v2 option 1: stale`), row("good", `answer ${good.id} v1 option 1: valid`)];
  const context = makeMessageDispatchHookContext({ thread: makeThreadResponse({ id: keeper }), queuedMessages: rows });
  expect(dispatch(context)).toEqual({ action: "proceed" });
  expect(dispatch(context)).toEqual({ action: "proceed" });
  expect(asks.get(good.id)?.status).toBe("answered");
  expect(asks.get(bad.id)?.status).toBe("open");
  const send = vi.fn<import("@get-bb/plugin-sdk").BbPluginApi["sdk"]["threads"]["send"]>().mockResolvedValue({ ok: true, delivery: "sent", messageSequence: 1 });
  await sweepOutbox(db, send, TAVERN);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject({ threadId: keeper, input: [{ text: expect.stringMatching(/^[^\n]+$/) }] });
  expect(db.prepare("SELECT COUNT(*) FROM outbox WHERE kind = 'ask-refusal'").pluck().get()).toBe(1);
});

it("the user's decision and note on a worker's exact act reach the worker and wake its Keeper once", () => {
  const { hold, asks, authority, db } = f;
  hold(worker, prodA);
  const [ask] = asks.list();
  authority.answerAsk(ask.id, ask.version, "approve", "Roll it back if the canary fails.");
  const rows = db.prepare("SELECT kind, target_thread_id AS target, payload FROM outbox").all() as { kind: string; target: string | null; payload: string }[];
  expect(rows.map(({ kind, target }) => [kind, target])).toEqual([["held-decision", worker], ["held-decision", null]]);
  expect(rows.map(({ payload }) => payload)).toEqual([
    expect.stringContaining(`Approved once: \`${prodA}\` `),
    expect.stringContaining(`The user approved once the worker’s call: ${prodA} `),
  ]);
  expect(rows.every(({ payload }) => payload.includes("Note: Roll it back if the canary fails."))).toBe(true);
  expect(rows[1].payload).not.toContain("Repeat the original call");
});
