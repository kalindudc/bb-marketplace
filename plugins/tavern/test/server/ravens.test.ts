import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { isHeld } from "../../src/core/held-acts.ts";
import { grantDirectory, recordGuardCall } from "../../src/guard/grants-file.ts";
import { matchToolCall } from "../../src/core/matcher.ts";
import { getOrInsertHeld } from "../../src/store/held-acts.ts";
import type { QuestId } from "../../src/core/ids.ts";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createAsks } from "../../src/server/asks.ts";
import { createRavens } from "../../src/server/ravens/reader.ts";
import { ravenCommandKeys, ravenPins } from "../../src/server/ravens/pins.ts";
import { createSettingsStore } from "../../src/server/settings/store.ts";
import { insertAsk } from "../../src/store/asks.ts";
import { readDelivery } from "../../src/store/outbox.ts";
import { readRaven, routeRaven } from "../../src/store/ravens.ts";
import { createQuest } from "../../src/store/quests.ts";
import { readSlot, replaceKeeper } from "../../src/store/slots.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { setGlobalPause, setQuestHold } from "../../src/store/pause.ts";
import { appendHistory } from "../../src/store/history.ts";
import { expectPlainWords } from "../fixtures/plain-words.ts";

const sourceThread = "https://chat.example/notes/42";
const draft = {
  question: "Which fixture?", why: "The test needs a choice.", meanwhile: "Prepare both.",
  options: [{ label: "Alpha", detail: "First" }, { label: "Beta", detail: "Second" }], recommendation: 2,
};
type Wire = { id: string; kind: "answer" | "raven"; by: string; typed: boolean; line: string; at: number; link: string;
  links: string[]; replyThread?: string; ravenIds: string[]; ravenAskHandles?: number[] };
type Events = BbPluginApi["sdk"]["threads"]["events"]["list"];
type Input = Parameters<BbPluginApi["sdk"]["threads"]["send"]>[0]["input"];
const longDraft = { ...draft, options: [
  { label: "Tavern Keeper README Discovery Test", detail: "First" },
  { label: "Tavern Raven Scratch Fixture", detail: "Second" },
] };

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "raven-test-"));
  const events: Awaited<ReturnType<Events>> = [];
  const list: Events = async ({ threadId, types, afterSeq, beforeSeq, limit }) => events.filter(row => row.threadId === threadId &&
    (!types || types.includes(row.type)) && (!afterSeq || row.seq > Number(afterSeq)) && (!beforeSeq || row.seq < Number(beforeSeq)))
    .reverse().slice(0, limit ? Number(limit) : events.length);
  const appUrl = "https://bb.example";
  const threadFacts = new Map<string, Partial<ReturnType<typeof makeThreadResponse>>>();
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, appUrl, dataDir: root, sdk: {
    projects: { list: async () => [] }, environments: { list: async () => [] },
    threads: { get: async ({ threadId }: { threadId: string }) => makeThreadResponse({ id: threadId, projectId: "proj_fixture", ...threadFacts.get(threadId) }), events: { list } },
  } });
  const db = registerTavern(bb, TAVERN);
  let spawns = 0;
  harness.sdk.stub("system.config", async () => ({ primaryHostId: null }));
  harness.sdk.stub("threads.spawn", async (input: Parameters<typeof bb.sdk.threads.spawn>[0]) => {
    const thread = makeThreadResponse({ id: `thr_spawn${++spawns}`, status: "pending", providerId: "pi",
      projectId: input.projectId, originPluginId: TAVERN.pluginId });
    const decision = await harness.inspection.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({
      thread, input: { text: input.prompt! }, requestedExecution: { providerId: "pi" }, attempt: "start-turn",
      experimental_submission: input.pluginSubmission!,
    }));
    expect(decision.action).toBe("proceed");
    return thread;
  });
  const makeQuest = (kind: "home" | "quest", threadId: string) => createQuest(db, {
    kind, shortName: kind, title: kind, mandate: "Fixture", keeper: { name: "Ada", threadId },
  }, 0).questId;
  const quest = makeQuest("quest", "thr_quest");
  const settings = createSettingsStore(bb, db, () => {}, () => {}, Date.now,
    { keys: ravenCommandKeys, prepare: ravenPins(bb, db).prepare });
  let now = 1000;
  const clock = () => now;
  const asks = createAsks(db, () => {}, clock);
  const failures: string[] = [];
  const ravens = createRavens(bb, db, TAVERN, asks, ravenPins(bb, db), join(root, "plugins", TAVERN.pluginId),
    settings.read, clock, () => .5, undefined, { changed: () => {}, failed: (_, body) => failures.push(body) });
  const failFlag = join(root, "fail-send"), unconfirmedFlag = join(root, "unconfirmed-send");
  // Like a real adapter, the fixture refuses a reply without the matching [raven <id>] prefix.
  const reader = join(root, "reader"), writer = join(root, "reply"), inbox = join(root, "inbox.json"), outbox = join(root, "outbox.jsonl");
  writeFileSync(reader, `#!/bin/sh\ncase "$1" in --help) exit 0;; esac\ncat "${inbox}"\n`, { mode: 0o700 });
  writeFileSync(writer, `#!/bin/sh\ncase "$1" in --help) echo tavern-raven-reply: json; exit 0;; esac\nif [ "$TAVERN_RAVEN_ACK" = 1 ]; then printf '{"ack":"%s","link":"%s"}\\n' "$TAVERN_RAVEN_ID" "$TAVERN_RAVEN_LINK" >> "${outbox}"; else if [ -f "${failFlag}" ]; then cat >/dev/null; echo "Fixture rejected the reply" >&2; exit 3; fi; body=$(cat); case "$body" in *'"text":"[raven '"$TAVERN_RAVEN_ID"'] '*) ;; *) echo "Reply needs the matching raven prefix" >&2; exit 1;; esac; printf '%s\\t%s\\n' "$TAVERN_RAVEN_THREAD" "$body" >> "${outbox}"; if [ -f "${unconfirmedFlag}" ]; then kill -TERM $$; fi; fi\n`, { mode: 0o700 });

  writeFileSync(outbox, "");
  const output = () => readFileSync(outbox, "utf8").split("\n").filter(Boolean).map(line => {
    const [target, json] = line.split("\t");
    return json === undefined ? JSON.parse(target) : { ...JSON.parse(json), target };
  });
  const load = () => settings.write({ ravenSource: reader, ravenReply: writer, ravenAck: writer, ravenIntervalMs: 1, ravenJitterMs: 0 }, null);
  const page = (items: unknown[], cursor = "page") => writeFileSync(inbox, JSON.stringify({ me: "self", cursor, items }));
  const poll = async (step = 10) => { now += step; await ravens.poll(new AbortController().signal); };
  const wire = (id: string, patch: Partial<Wire> = {}): Wire => ({
    id, kind: "raven", by: "self", typed: true, line: "raven@tavern Check the fixture", at: clock(),
    link: sourceThread, links: [], replyThread: sourceThread, ravenIds: [], ...patch,
  });
  const answer = (id: string, line: string, patch: Partial<Wire> = {}) => wire(id, { kind: "answer", at: clock() + 1, line, ...patch });
  const ids = () => db.prepare<[], string>("SELECT raven_id FROM ravens ORDER BY rowid").pluck().all();
  function request(threadId: string, input: Input, steeredTurn?: string, originPluginId?: string) {
    const seq = events.length + 1, requestId = `request-${seq}`, providerThreadId = "fixture";
    const common = { id: requestId, threadId, createdAt: clock() };
    const scope = { kind: "turn" as const, turnId: steeredTurn ?? `turn-${seq}` };
    events.push(
      { ...common, seq, type: "client/turn/requested", scope: { kind: "thread" }, data: {
        requestId, input, ...(originPluginId && { originPluginId }), direction: "outbound", source: "tell", initiator: "agent", senderThreadId: null,
        target: steeredTurn ? { kind: "steer", expectedTurnId: steeredTurn } : { kind: "new-turn" },
        request: { method: "turn/start", params: {} },
        execution: { model: "fixture", permissionMode: "auto", reasoningLevel: "low", serviceTier: "default", source: "client/turn/requested" },
      } },
      { ...common, seq: seq + 1, type: "turn/input/accepted", scope, data: { clientRequestId: requestId, providerThreadId } },
    );
    return { common, scope, providerThreadId };
  }
  async function idle(threadId: string, lastAssistantText: string | null, input?: Input,
    assistantText = lastAssistantText, parentToolCallId?: string, nextInput?: Input, originalInput?: Input, originPluginId?: string) {
    if (input) {
      const original = originalInput && request(threadId, originalInput);
      const { common, scope, providerThreadId } = request(threadId, input, original && original.scope.turnId, originPluginId), { length } = events;
      events.push(
        { ...common, seq: length + 1, type: "item/completed", scope, data: { providerThreadId,
          item: { id: "reply", type: "agentMessage", text: assistantText ?? "", parentToolCallId } } },
        { ...common, seq: length + 2, type: "turn/completed", scope, data: { providerThreadId, status: "completed" } },
      );
    }
    if (nextInput) request(threadId, nextInput);
    await harness.behavior.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: threadId, updatedAt: clock() }), lastAssistantText });
  }
  async function wakes() {
    const sent: { threadId: string; input: Input }[] = [];
    await sweepOutbox(db, async ({ threadId, input }) => {
      sent.push({ threadId, input });
      return { ok: true, delivery: "sent", messageSequence: null };
    }, TAVERN, clock);
    return sent;
  }
  const call = (threadId: string, name: string, params: object) => harness.behavior.callAgentTool(`tavern_${name}`, params, { threadId });
  const startFrom = async (ravenId: string) => JSON.parse(await call("thr_home", "start", {
    projectId: "proj_fixture", ravenId, goal: "Suggest five titles", name: "Story titles",
  }) as string) as { quest: { questId: QuestId }; keeper: { name: string; threadId: string } };
  const configure = async (...values: string[]) => {
    const result = await harness.behavior.runCli(["settings", "set", ...values]);
    expect(result.exitCode, result.stderr).toBe(0);
  };
  return { db, makeQuest, asks, quest, ravens, settings, harness, root, load, page, poll, wire, answer,
    ids, output, reader, clock, idle, wakes, call, startFrom, configure, writer, appUrl, threadFacts,
    failFlag, unconfirmedFlag, failures,
    async failed(threadId: string, input: Input) {
      const { common, scope } = request(threadId, input);
      await harness.behavior.emitThreadEvent("turn.failed", {
        threadId, requestId: common.id, turnId: scope.turnId, originPluginId: TAVERN.pluginId, attemptNumber: 1,
        inputAccepted: true, rateLimits: null, errorInfo: { category: "rate-limit", httpStatusCode: 429, providerCode: null },
      });
    },
  };
}

let f: ReturnType<typeof fixture>;
beforeEach(() => { f = fixture(); });
afterEach(async () => { await f.harness.lifecycle.dispose(); rmSync(f.root, { recursive: true }); });

it("baselines, rejects overfull pages, persists dedupe, waits for home and folds reader wakes", async () => {
  await expect(f.ravens.send({ text: "no home" }, "CLI")).rejects.toThrow(/home start/);
  await f.load();
  f.page([f.wire("baseline")]);
  await f.poll();
  expect(f.ids()).toEqual([]);
  f.page([f.wire("a"), f.wire("a"), f.wire("not-me", { by: "other" }), null]);
  await f.poll();
  expect(f.ids()).toHaveLength(1);
  expect(f.output()).toEqual([{ ack: f.ids()[0], link: sourceThread }]);
  expect(readDelivery(f.db, `raven-in:${f.ids()[0]}`)).toBeUndefined();
  const home = f.makeQuest("home", "thr_home");
  f.page([f.wire("b")]);
  await f.poll();
  const [a, b] = f.ids();
  expect(readDelivery(f.db, `raven-in:${a}`)).toMatchObject({ questId: home, state: "pending", event: expect.stringContaining(b) });
  expect(readDelivery(f.db, `raven-in:${b}`)?.state).toBe("folded");
  const direct = await f.ravens.send({ text: "check this", link: sourceThread }, "CLI");
  expect(readDelivery(f.db, `raven-in:${direct.id}`)?.notBefore).toBe(f.clock());
  await expect(f.ravens.act("thr_quest", { action: "route", id: a, quest: f.quest })).rejects.toThrow(/home Keeper/);
  await f.ravens.act("thr_home", { action: "route", id: a, quest: f.quest });
  expect(readDelivery(f.db, `raven-route:${a}`)).toMatchObject({ threadId: null, questId: f.quest, state: "pending" });
  await f.ravens.act("thr_home", { action: "aside", id: b, text: "Not needed" });
  expect(readRaven(f.db, b)).toMatchObject({ outcome: "set aside", reason: "Not needed" });
  await f.settings.write({ ravenItemsPerRead: 1 }, null);
  const good = f.ravens.status().lastGoodRead;
  f.page([f.wire("over-a"), f.wire("over-b")], "do not commit");
  await f.poll();
  expect(f.ravens.status()).toMatchObject({ lastGoodRead: good, lastError: expect.stringContaining("item limit") });
  f.page([f.wire("b")]);
  await f.poll(15_000);
  expect(f.ids()).toHaveLength(3);
});

it("delivers a reader raven at the configured fold deadline, not before", async () => {
  f.makeQuest("home", "thr_home");
  await f.load();
  expect(f.settings.read().ravenFoldSeconds).toBe(120);
  await f.settings.write({ ravenFoldSeconds: 5 }, null);
  f.page([]); await f.poll();
  f.page([f.wire("one")]); await f.poll();
  const first = f.ids()[0];
  expect(readDelivery(f.db, `raven-in:${first}`)?.notBefore).toBe(f.clock() + 5_000);
  await f.poll(4_999);
  expect(await f.wakes()).toEqual([]);
  await f.poll(1);
  expect(await f.wakes()).toMatchObject([{ threadId: "thr_home", input: [{ text: expect.stringContaining(`Raven ${first}`) }] }]);
});

it.each(["busy", "missing", "failed"] as const)(
  "waits for the fold plus notice threshold and posts one %s notice", async state => {
    if (state !== "missing") f.makeQuest("home", "thr_home");
    await f.load();
    await f.settings.write({ ravenFoldSeconds: 5, ravenWaitNoticeSeconds: 2 }, null);
    if (state === "busy") f.threadFacts.set("thr_home", { status: "active" });
    if (state === "failed") f.threadFacts.set("thr_home", { status: "error" });
    f.page([]); await f.poll();
    f.page([f.wire("one")]); await f.poll();
    await f.poll(6_999);
    expect(f.output().filter(row => row.body)).toEqual([]);
    await f.poll(1);
    await f.poll(60_000);
    const notice = f.output().filter(row => row.body);
    expect(notice).toHaveLength(1);
    expect(notice[0].target).toBe(sourceThread);
    if (state === "missing") expect(await intake()).toMatchObject({ standing: null, intake: [{ id: notice[0].ravenId }] });
    expect(notice[0].body).toMatch(state === "busy" ? /busy/ : state === "missing" ? /unavailable.*Start Home Keeper/
      : /unavailable.*failed.*Replace Home Keeper/);
    if (state === "busy") {
      f.threadFacts.set("thr_home", { status: "error" });
      await f.poll(); await f.poll();
      expect(f.output().filter(row => row.body).map(row => row.body)).toEqual([expect.stringMatching(/busy/)]);
    }
  });

it("posts failed turn feedback once to each raven in the failed fold, not to another waiting raven", async () => {
  f.makeQuest("home", "thr_home");
  await f.load();
  await f.settings.write({ ravenFoldSeconds: 5 }, null);
  f.page([]); await f.poll();
  f.page([f.wire("one"), f.wire("two")]); await f.poll();
  f.page([]); await f.poll(5_000);
  const [sent] = await f.wakes();
  f.page([f.wire("three")]); await f.poll();
  await f.failed("thr_home", [{ type: "text", text: "Unrelated user turn", mentions: [] }]);
  await f.failed("thr_home", sent.input);
  await f.failed("thr_home", sent.input);
  expect(f.output().filter(row => row.body).map(row => [row.ravenId, row.body])).toEqual(
    f.ids().slice(0, 2).map(id => [id, expect.stringMatching(/couldn.t process.*rate limit/)]));
});

it("tells chat why routing failed once and still lets the home Keeper route it", async () => {
  f.makeQuest("home", "thr_home");
  await f.load();
  f.page([]); await f.poll();
  f.page([f.wire("one")]); await f.poll();
  const [id] = f.ids();
  for (let i = 0; i < 2; i++) await expect(f.ravens.act("thr_home", { id, action: "route", quest: "missing" }))
    .rejects.toThrow("Choose an open quest or outpost.");
  await f.ravens.act("thr_home", { id, action: "route", quest: f.quest });
  expect(f.output().filter(row => row.body).map(row => row.body)).toEqual([
    expect.stringMatching(/couldn.t route.*not open or no longer exists/i), expect.stringMatching(/Routed to/),
  ]);
});

it("requires confirmation to pin agent-edited commands, refuses changed bytes, and stops under pause", async () => {
  const pending = await f.settings.write({ ravenSource: f.reader }, "thr_agent");
  expect(pending.confirmation).not.toBeNull();
  expect(f.settings.read().ravenSource).toBe("");
  expect(f.db.prepare("SELECT * FROM raven_pins").all()).toHaveLength(0);
  await f.settings.answer(pending.confirmation!, 1, true);
  expect(f.settings.read().ravenSource).toBe(f.reader);
  const ack = await f.settings.write({ ravenAck: f.writer }, "thr_agent");
  expect(ack.confirmation).not.toBeNull();
  expect(f.settings.read().ravenAck).toBe("");
  expect(f.db.prepare("SELECT key FROM raven_pins WHERE key = 'ravenAck'").all()).toHaveLength(0);
  await f.settings.answer(ack.confirmation!, 1, true);
  expect(f.settings.read().ravenAck).toBe(f.writer);
  await f.load();
  f.page([]);
  await f.poll();
  const good = f.ravens.status().lastGoodRead;
  appendFileSync(f.reader, "# changed\n");
  setGlobalPause(f.db, true, f.clock());
  await f.poll(100);
  expect(f.ravens.status()).toMatchObject({ paused: true, lastGoodRead: good, lastError: null });
  setGlobalPause(f.db, false);
  await f.poll();
  expect(f.ravens.status().lastError).toContain("changed since it was pinned");
  await f.settings.write({ ravenSource: f.reader }, null);
  await f.poll(15_000);
  expect(f.ravens.status().lastError).toBeNull();
});

it("sends each version once, refuses stale, untyped, pre-send and duplicate answers, and voids a timed default", async () => {
  f.makeQuest("home", "thr_home");
  await f.load();
  f.page([]); await f.poll();
  f.page([f.wire("raven")]); await f.poll();
  const [id] = f.ids();
  await f.ravens.act("thr_home", { action: "route", id, quest: f.quest });
  const first = f.asks.create("thr_quest", draft);
  await f.poll(); await f.poll();
  expect(f.output().filter(row => row.asks?.[0]?.handle === 1)).toHaveLength(1);
  const current = f.asks.revise("thr_quest", first.id, 1, "New choices.", { ...draft, defaultAt: f.clock() + 200 });
  await f.poll();
  expect(f.output().filter(row => row.asks?.[0]?.handle === 2)).toHaveLength(1);
  f.page([
    f.answer("stale", `raven@tavern ${id}.1 1`), f.answer("old", `raven@tavern ${id}.2 1`, { at: 0 }),
    f.answer("reaction", `raven@tavern ${id}.2 1`, { typed: false }), f.answer("other", `raven@tavern ${id}.2 1`, { by: "other" }),
    f.answer("context", "approve", { ravenIds: [id] }),
  ]);
  await f.poll();
  expect(f.asks.get(current.id)?.answer).toBeNull();
  f.page([f.answer("valid", `raven@tavern ${id}.2 bEtA`), f.answer("duplicate", `raven@tavern ${id}.2 1`)]);
  await f.poll();
  expect(f.asks.get(current.id)?.answer).toMatchObject({ text: "Beta", option: 2, surface: "slack" });
  expect(readDelivery(f.db, `ask-default:${current.id}`)).toBeUndefined();
  expect(f.output().some(row => row.body === "Card 2 is already answered: Beta.")).toBe(true);
  expect(f.output().some(row => row.body === "Card 2 answered: Beta.")).toBe(true);
});

const replies = () => f.output().filter(row => row.body);
const owed = () => f.db.prepare("SELECT * FROM raven_owed ORDER BY rowid").all();
const advance = () => f.poll(180_000);
const intake = () => f.harness.behavior.callRpc("home.view", {});

it.each(["route", "aside"] as const)("retries one definite %s reply failure and settles once", async action => {
  const id = await waitingRaven();
  writeFileSync(f.failFlag, "");
  await f.ravens.act("thr_home", { id, action, quest: f.quest, text: "Already covered" });
  expect(owed()).toEqual([expect.objectContaining({ attempts: 1, last_error: expect.stringContaining("exit 3"), settled_at: null })]);
  rmSync(f.failFlag);
  await f.poll(1);
  expect(replies()).toHaveLength(0);
  await advance();
  await advance();
  expect(replies()).toEqual([expect.objectContaining({ target: sourceThread, ravenId: id,
    body: expect.stringMatching(action === "route" ? /Routed to Ada.*quest/ : /Set aside: Already covered/) })]);
  if (action === "route") expect(replies()[0].quest.url).toContain(f.quest);
  expect(owed()).toEqual([expect.objectContaining({ attempts: 2, settled_by: "fallback" })]);
});

it("lets a Keeper reply inside the grace period instead of sending a fallback", async () => {
  const id = await waitingRaven();
  await f.ravens.act("thr_home", { id, action: "reply", text: "I am handling it." });
  await advance(); await advance();
  expect(replies().map(row => row.body)).toEqual(["I am handling it."]);
  expect(owed()).toEqual([expect.objectContaining({ settled_by: "keeper" })]);
});

it.each(["follow-up", "answer"] as const)("settles a %s once, even across two ticks", async kind => {
  const id = await routedRaven();
  await f.wakes();
  if (kind === "answer") { f.asks.create("thr_quest", draft); await f.poll(); }
  const before = replies().length;
  f.page([f.answer("inbound", kind === "answer" ? "2" : "One more thought.", { ravenIds: [id] })]);
  await f.poll(1);
  const [wake] = await f.wakes();
  await Promise.all([advance(), advance()]);
  expect(replies().slice(before)).toEqual([expect.objectContaining({ ravenId: id, target: sourceThread,
    body: expect.stringMatching(kind === "answer" ? /Card 1 answered: Beta/ : /follow-up reached Ada/) })]);
  if (kind === "follow-up") {
    expect(replies().at(-1).text).toContain("https://bb.example/projects/proj_fixture/threads/thr_quest");
    await f.idle(wake.threadId, "Late automatic relay", wake.input);
    expect(replies().slice(before)).toHaveLength(1);
  }
  expect(owed()).toEqual([
    expect.objectContaining({ settled_by: "tavern" }),
    expect.objectContaining({ item_id: "inbound", settled_by: kind === "answer" ? "tavern" : "fallback" }),
  ]);
});

it("holds replies until both Tavern and the quest resume", async () => {
  const id = await waitingRaven();
  setQuestHold(f.db, f.quest, true, f.clock());
  await f.ravens.act("thr_home", { id, action: "route", quest: f.quest });
  setGlobalPause(f.db, true, f.clock());
  await advance();
  expect(replies()).toHaveLength(0);
  setGlobalPause(f.db, false);
  await advance();
  expect(replies()).toHaveLength(0);
  expect(await intake()).toMatchObject({ intake: [{ id, replyState: "owed" }] });
  expect(owed()).toEqual([expect.objectContaining({ attempts: 0, settled_at: null })]);
  setQuestHold(f.db, f.quest, false, f.clock());
  await f.poll();
  expect(replies()).toHaveLength(1);
});

it.each(["unconfirmed", "exhausted"] as const)("shows a %s reply in bb and does not try again", async mode => {
  const id = await waitingRaven();
  writeFileSync(mode === "unconfirmed" ? f.unconfirmedFlag : f.failFlag, "");
  await f.ravens.act("thr_home", { id, action: "route", quest: f.quest });
  await advance(); await advance(); await advance();
  expect(replies()).toHaveLength(mode === "unconfirmed" ? 1 : 0);
  expect(owed()).toEqual([expect.objectContaining({ attempts: mode === "unconfirmed" ? 1 : 3, settled_at: null })]);
  expect(await intake()).toMatchObject({ intake: [{ id, replyState: "failed" }] });
  expect(f.failures).toEqual([expect.stringMatching(/couldn't reply in Slack to your raven "Check the fixture"/)]);
  expect(f.failures[0]).toContain(mode === "unconfirmed" ? "Delivery could not be confirmed" : "exit 3");
  expectPlainWords(f.failures);
});

async function routedRaven() {
  f.makeQuest("home", "thr_home");
  await f.load();
  f.page([]); await f.poll();
  f.page([f.wire("raven")]); await f.poll();
  const [id] = f.ids();
  await f.ravens.act("thr_home", { action: "route", id, quest: f.quest });
  return id;
}

it.each([false, true])("delivers batch questions one by one and accepts Slack and Tavern together: %s", async mixed => {
  const id = await routedRaven();
  const questions = ["Forge", "Notes", "Alerts"].map(header => ({
    header, question: `${header}?`, options: draft.options, recommendation: draft.recommendation,
  }));
  const ask = f.asks.createBatch("thr_quest", questions);
  const sent = () => f.output().filter(row => row.asks?.length);
  await f.poll();
  expect(sent().map(row => row.body)).toEqual(["Card 1, question 1 of 3: Forge"]);
  const first = f.answer("first", `${id}.1 2`);
  f.page([f.answer("untyped-batch", `${id}.1 2`, { typed: false }), first, f.answer("too-soon", `${id}.1 1`)]);
  await f.poll();
  expect(f.asks.get(ask.id)).toMatchObject({ status: "open", slackAnswers: [{ action: "option", option: 2 }] });
  expect(readDelivery(f.db, `ask-answer:${ask.id}`)).toBeUndefined();
  expect(sent().map(row => row.body)).toEqual(["Card 1, question 1 of 3: Forge", "Card 1, question 2 of 3: Notes"]);
  f.page([first, f.answer("second", "skip", { ravenIds: [id] })]);
  await f.poll();
  expect(sent()).toHaveLength(3);
  expect(f.asks.get(ask.id)?.answer).toBeNull();
  if (mixed) {
    f.asks.answer(ask.id, ask.version, { action: "batch", answers: [
      { action: "option", option: 2 }, { action: "skip" }, { action: "words", text: "Only when needed." },
    ] });
  } else f.page([f.answer("third", `${id}.1 my answer: Only when needed.`)]);
  await f.poll(); await f.poll();
  expect(f.asks.get(ask.id)?.answer).toMatchObject({ surface: mixed ? "card" : "slack", batch: [
    { header: "Forge", answer: "Beta" }, { header: "Notes", answer: "Skipped" }, { header: "Alerts", answer: "In your own words: Only when needed." },
  ] });
  expect(f.output().filter(row => row.body === (mixed ? "Card 1 was answered in Tavern." : "Card 1 answered. All 3 answers were saved for Ada."))).toHaveLength(1);
  expect((await f.wakes()).filter(row => row.input.some(part => part.type === "text" && part.text.includes("Only when needed.")))).toHaveLength(1);
});

it("posts one routing line to the source thread after routing to an existing quest", async () => {
  f.makeQuest("home", "thr_home");
  await f.load();
  f.page([]); await f.poll();
  f.page([f.wire("raven")]); await f.poll();
  const [id] = f.ids();
  const route = { action: "route" as const, id, quest: f.quest, text: "Checking the fixture.\nUsing two suites." };
  await f.ravens.act("thr_home", route);
  await expect(f.ravens.act("thr_home", route)).rejects.toThrow(/already has an outcome/);
  expect(f.output().filter(row => row.body)).toEqual([expect.objectContaining({
    ravenId: id, target: sourceThread, body: 'Routed to Ada (quest "quest"): Checking the fixture. Using two suites.',
  })]);
});

it("posts a quest start, report and actual close only to the founding raven thread", async () => {
  const id = await waitingRaven();
  const { quest, keeper } = await f.startFrom(id);
  const otherThread = "https://chat.example/notes/99";
  f.page([f.wire("other", { link: otherThread, replyThread: otherThread })]); await f.poll();
  const other = f.ids().at(-1)!;
  await f.ravens.act("thr_home", { action: "route", id: other, quest: quest.questId });
  await f.call(keeper.threadId, "tell", { to: "home", message: "I need a replacement.", replaceMe: true });
  await f.call(keeper.threadId, "tell", { to: "home", message: "Five titles are ready. " + "More detail. ".repeat(30) });
  const close = { summary: "The Glass Horizon is my pick.", doneWhen: [], notDone: "Nothing" };
  await f.call(keeper.threadId, "close", close);
  expect(f.db.prepare("SELECT state FROM quests WHERE quest_id = ?").pluck().get(quest.questId)).toBe("open");
  await f.harness.behavior.callRpc("quest.close", { questId: quest.questId, ...close });
  await f.harness.behavior.callRpc("quest.close", { questId: quest.questId, ...close });
  const posts = f.output().filter(row => row.body && row.ravenId === id);
  const questUrl = `${f.appUrl}/plugins/tavern/tavern/quest/${quest.questId}`;
  expect(posts).toEqual([
    expect.objectContaining({ body: `Routed to ${keeper.name} (quest "Story titles").` }),
    expect.objectContaining({ body: expect.stringMatching(/^Five titles are ready\..+…$/) }),
    expect.objectContaining({ body: `Story titles has ended.\n${close.summary}` }),
  ]);
  for (const post of posts) {
    expect(post).toMatchObject({ target: sourceThread, quest: { title: "Story titles", url: questUrl } });
    expect(post.text).toContain(questUrl);
    expect(post.text.length).toBeLessThanOrEqual(220);
  }
  expect(f.output().filter(row => row.target === otherThread).map(row => row.body)).toEqual([
    expect.stringContaining("Routed to"),
  ]);
});

it("sends a status to the founding raven only, without settling replies it owes", async () => {
  const id = await waitingRaven();
  const { quest, keeper } = await f.startFrom(id);
  expect(f.ravens.prepareStatus("thr_quest", "Checking the sample.")).toBeUndefined();
  const queued = owed();
  const send = f.ravens.prepareStatus(keeper.threadId, "Checking the sample.")!;
  expect(await send()).toBe("sent");
  expect(f.output().at(-1)).toMatchObject({ ravenId: id, target: sourceThread, body: "Checking the sample." });
  expect(owed()).toEqual(queued);
  writeFileSync(f.failFlag, "");
  expect(await f.ravens.prepareStatus(keeper.threadId, "The sample passed.")!()).toBe("failed");
  rmSync(f.failFlag);
  writeFileSync(f.unconfirmedFlag, "");
  expect(await f.ravens.prepareStatus(keeper.threadId, "Checking the report.")!()).toBe("unconfirmed");
  expect(owed()).toEqual(queued);
  setQuestHold(f.db, quest.questId, true);
  expect(await f.ravens.prepareStatus(keeper.threadId, "Do not send while paused.")!()).toBe("failed");
  expect(f.output().some(row => row.body === "Do not send while paused.")).toBe(false);
});

it("does not post lifecycle messages without the raven's own recorded reply thread", async () => {
  const id = await waitingRaven({ replyThread: undefined });
  const { quest, keeper } = await f.startFrom(id);
  await f.call(keeper.threadId, "tell", { to: "home", message: "In bb only." });
  await f.harness.behavior.callRpc("quest.close", { questId: quest.questId, summary: "Done in bb.", doneWhen: [], notDone: "Nothing" });
  expect(f.output()).toEqual([{ ack: id, link: sourceThread }]);
});

it("shares the per-raven reply budget across routing, reports and close without blocking quest work", async () => {
  const id = await waitingRaven();
  await f.configure("ravenPerHour=1");
  const { quest, keeper } = await f.startFrom(id);
  await f.call(keeper.threadId, "tell", { to: "home", message: "Ready to close." });
  await f.harness.behavior.callRpc("quest.close", { questId: quest.questId, summary: "Done.", doneWhen: [], notDone: "Nothing" });
  const secondThread = "https://chat.example/notes/47";
  f.page([f.wire("second", { link: secondThread, replyThread: secondThread })]); await f.poll();
  const [, second] = f.ids();
  await f.startFrom(second);
  expect(f.output().filter(row => row.body)).toEqual([
    expect.objectContaining({ ravenId: id, target: sourceThread, body: expect.stringContaining("Routed to") }),
    expect.objectContaining({ ravenId: second, target: secondThread, body: expect.stringContaining("Routed to") }),
  ]);
  expect(f.db.prepare("SELECT state FROM quests WHERE quest_id = ?").pluck().get(quest.questId)).toBe("closed");
});

async function waitingRaven(patch?: Partial<Wire>) {
  f.makeQuest("home", "thr_home");
  await f.load();
  await f.configure(`ravenSource=${f.reader}`, `ravenReply=${f.writer}`, "ravenReplyChars=220");
  f.page([]); await f.poll();
  f.page([f.wire("raven", patch)]); await f.poll();
  return f.ids()[0];
}

it.each([
  { text: "bEtA", handles: [1], option: 2, label: "Beta" },
  { text: "1", handles: [], option: 1, label: "Alpha" },
  { text: "Beta please", handles: [99], option: 2, label: "Beta" },
  { text: "Please pick the first one", handles: [], option: 1, label: "Alpha" },
  { text: "option 2", handles: undefined, option: 2, label: "Beta" },
])("answers the one offer with bare option $text", async ({ text, handles, option, label }) => {
  const id = await routedRaven();
  const ask = f.asks.create("thr_quest", draft);
  await f.poll();

  f.page([f.answer("answer", text, { ravenIds: [id], ravenAskHandles: handles })]);
  await f.poll();

  expect(f.asks.get(ask.id)?.answer).toMatchObject({ text: label, option, surface: "slack" });
  expect(readDelivery(f.db, `ask-answer:${ask.id}`)).toMatchObject({ kind: "answer" });
  expect(f.db.prepare("SELECT count(*) FROM outbox WHERE kind = 'raven-context'").pluck().get()).toBe(0);
});

it.each([
  { text: "Both suites, please", handles: [1, 2], open: 2 },
  { text: "Both suites, please", handles: [1], open: 1 },
  { text: "pr42 looks good", handles: [1], open: 1 },
])("keeps $text as context with handles $handles and $open open asks", async ({ text, handles, open }) => {
  const id = await routedRaven();
  const asks = Array.from({ length: open }, () => f.asks.create("thr_quest", draft));
  await f.poll();

  f.page([f.answer("context", text, { ravenIds: [id], ravenAskHandles: handles })]);
  await f.poll();

  expect(asks.map(ask => f.asks.get(ask.id)?.answer)).toEqual(asks.map(() => null));
  expect(f.db.prepare("SELECT payload FROM outbox WHERE kind = 'raven-context'").pluck().all()).toEqual([
    expect.stringContaining(`approves nothing):\n${text}`),
  ]);
});

it("answers a natural selection and relays the woken Keeper's final text only to its raven", async () => {
  const id = await routedRaven();
  await f.wakes(); // Deliver the route before the later answer so this is a raven-only turn.
  const ask = f.asks.create("thr_quest", longDraft);
  await f.poll();
  f.page([f.answer("natural", "Leya go with tavern keeper readme discovery one", { ravenIds: [id] })]);
  await f.poll();
  expect(f.asks.get(ask.id)?.answer).toMatchObject({ option: 1, text: longDraft.options[0].label, surface: "slack" });
  expect(f.output()).toContainEqual(expect.objectContaining({ target: sourceThread, body: `Card 1 answered: ${longDraft.options[0].label}.` }));
  const [wake] = await f.wakes();
  await f.idle(wake.threadId, "I selected the discovery fixture.", wake.input, undefined, undefined,
    [{ type: "text", text: "The next queued BB turn has already started", mentions: [] }]);
  await f.idle(wake.threadId, "I selected the discovery fixture.");
  await f.idle(wake.threadId, "Unrelated bb reply.", [{ type: "text", text: "Unrelated bb follow-up", mentions: [] }]);
  expect(f.output().filter(row => row.body?.includes("selected the discovery fixture")))
    .toEqual([expect.objectContaining({ target: sourceThread, ravenId: id })]);
  expect(f.output().some(row => row.body?.includes("Unrelated bb reply"))).toBe(false);
});

it.each([true, false])("keeps unrelated input and assistant output in bb when a raven shares the turn (raven steer: %s)", async ravenSteers => {
  const id = await routedRaven();
  await f.wakes();
  f.page([f.answer("note", "Please check again", { ravenIds: [id] })]);
  await f.poll();
  const [wake] = await f.wakes();
  const typed: Input = [{ type: "text", text: "My private bb note", mentions: [] }];
  await f.idle(wake.threadId, "Private bb reply", ravenSteers ? wake.input : typed, undefined, undefined,
    undefined, ravenSteers ? typed : wake.input);
  expect(f.output().filter(row => row.body?.includes("Private bb reply"))).toEqual([]);
  expect(f.output()).toContainEqual(expect.objectContaining({
    ravenId: id, target: sourceThread, body: "Your Keeper finished this turn in bb. Open the thread for details.",
  }));
});

it.each([TAVERN.pluginId, "another-plugin"])("keeps the original raven reply only after Tavern’s own status nudge (%s)", async pluginId => {
  const id = await routedRaven();
  await f.wakes();
  f.page([f.answer("note", "Please check again", { ravenIds: [id] })]);
  await f.poll();
  const [wake] = await f.wakes();
  const reminder: Input = [{ type: "text", visibility: "agent-only", mentions: [],
    text: "Post a short status with tavern_status so the person following this quest can see what you’re doing." }];
  const response = "The reading is unchanged.";
  await f.idle(wake.threadId, response, reminder, undefined, undefined, undefined, wake.input, pluginId);
  const relay = f.output().filter(row => row.body?.includes(response));
  expect(relay).toHaveLength(pluginId === TAVERN.pluginId ? 1 : 0);
  if (relay.length) expect(relay[0]).toMatchObject({ ravenId: id, target: sourceThread });
});

it("clarifies a shared label without answering or waking a Keeper", async () => {
  const id = await routedRaven();
  const ask = f.asks.create("thr_quest", longDraft);
  await f.poll();
  f.page([f.answer("ambiguous", "Go with the Tavern one, please", { ravenIds: [id] })]);
  await f.poll();
  await f.poll();
  expect(f.asks.get(ask.id)?.answer).toBeNull();
  expect(f.db.prepare("SELECT count(*) FROM outbox WHERE kind IN ('answer', 'raven-context')").pluck().get()).toBe(0);
  expect(f.output().filter(row => row.body?.startsWith("Which one:"))).toEqual([expect.objectContaining({
    ravenId: id, target: sourceThread,
    body: "Which one: 1 Tavern Keeper README Discovery Test, or 2 Tavern Raven Scratch Fixture? Reply with the number.",
  })]);
});

it.each([
  { text: "don't close it yet", explicit: false, kind: "close" },
  { text: "do not close", explicit: false, kind: "close" },
  { text: "please don't close", explicit: true, kind: "close" },
  { text: "please close it", explicit: false, kind: "close" },
  { text: "don't confirm", explicit: false, kind: "auto-close" },
  { text: "please confirm", explicit: true, kind: "auto-close" },
])("leaves the $kind card open for $text (explicit: $explicit)", async ({ text, explicit, kind }) => {
  const id = await routedRaven();
  if (kind === "close") {
    await f.call("thr_quest", "close", { summary: "Fixture", notDone: "Unfinished", doneWhen: [] });
  } else {
    await f.call("thr_quest", "work", { action: "auto-close", value: "all-done-when" });
  }
  const [ask] = f.asks.list(f.quest);
  await f.poll();
  const offer = f.output().at(-1).asks[0];
  f.page([f.answer("unsafe", explicit ? `raven@tavern ${id}.1 ${text}` : text, { ravenIds: [id] })]);
  await f.poll();
  expect(f.asks.get(ask.id)?.answer).toBeNull();
  expect(f.output().at(-1).body).toMatch(/number/i);
  expect(readDelivery(f.db, `ask-effect:${ask.id}`)).toBeUndefined();
  if (kind === "close") expect(offer).toMatchObject({
    reply: `raven@tavern ${id}.1 2`, options: [{ recommended: false }, { recommended: true }],
  });
  f.page([f.answer("exact", kind === "close" ? "Keep open" : "2", { ravenIds: [id] })]);
  await f.poll();
  expect(f.asks.get(ask.id)?.answer).toMatchObject({ option: 2, surface: "slack" });
});

it("keeps an unrelated reply as context while an effect ask is open", async () => {
  const id = await routedRaven();
  await f.call("thr_quest", "close", { summary: "Fixture", notDone: "Unfinished", doneWhen: [] });
  const [ask] = f.asks.list(f.quest);
  await f.poll();
  f.page([f.answer("context", "What happened to the delivery?", { ravenIds: [id] })]);
  await f.poll();
  expect(f.asks.get(ask.id)?.answer).toBeNull();
  expect(f.db.prepare("SELECT count(*) FROM outbox WHERE kind = 'raven-context'").pluck().get()).toBe(1);
});

it.each([
  "ghp_" + "a".repeat(36), "gho_" + "a".repeat(36), "github_pat_" + "a".repeat(50),
  "glpat-" + "a".repeat(20), ...["a", "b", "p", "o", "s", "r"].map(kind => `xox${kind}-12345-5678-fixture`),
  "AKIA" + "A".repeat(16),
  "-----BEGIN OPENSSH PRIVATE KEY-----\nfixture\n-----END OPENSSH PRIVATE KEY-----",
  "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----",
  "Bearer " + "a".repeat(30),
])("redacts token format %# before plain and structured Slack output", async (fixtureSecret) => {
  const id = await routedRaven();
  const ask = f.asks.create("thr_quest", { ...draft, why: `Credential: ${fixtureSecret}` });
  await f.poll();
  expect(f.output().at(-1).asks[0]).toMatchObject({ why: "Credential: [redacted]" });
  await f.wakes();
  f.page([f.answer("follow", "What was the outcome?", { ravenIds: [id] })]); await f.poll();
  const [wake] = await f.wakes();
  await f.idle(wake.threadId, `Credential: ${fixtureSecret}`, wake.input);
  expect(f.output().at(-1)).toMatchObject({ body: "Credential: [redacted]", text: expect.stringContaining("[redacted]") });
  expect(JSON.stringify(f.output())).not.toContain(fixtureSecret);
  expect(f.asks.get(ask.id)?.answer).toBeNull();
});

it.each(["card", "guard receipt"])("redacts exact held commands from the offer and Keeper relay (%s)", async source => {
  const id = await routedRaven();
  const command = "gh pr merge 42";
  const match = matchToolCall("bash", { command }, { cwd: f.root, holdForgeMerges: true });
  if (!isHeld(match)) throw new Error("Expected held fixture");
  if (source === "card") getOrInsertHeld(f.db, f.quest, "thr_quest", "receipt-fixture", match, "user");
  else recordGuardCall(grantDirectory(join(f.root, "plugins", TAVERN.pluginId), "thr_quest"), {
    threadId: "thr_quest", at: f.clock(), match, decision: "held",
  });
  f.asks.create("thr_quest", { ...draft, why: `Pending: ${command}` });
  await f.poll();
  expect(f.output().at(-1).asks[0].why).toBe("Pending: a held command (see bb)");
  await f.wakes();
  f.page([f.answer("follow", "Can you summarize?", { ravenIds: [id] })]); await f.poll();
  const [wake] = await f.wakes();
  await f.idle(wake.threadId, `I stopped \`${command}\`.`, wake.input);
  expect(f.output().at(-1).body).toContain("a held command (see bb)");
  expect(JSON.stringify(f.output())).not.toContain(command);
});

it("sends plain words to the adapter and records a failed reply without treating it as the latest report", async () => {
  const id = await routedRaven();
  const ask = f.asks.create("thr_quest", draft);
  await f.poll();
  const oldBody = `Answered ask ${ask.id} v1. state: "closed"\n::tavern-ask{id="${ask.id}"}\nA stray thr_unmapped.`;
  await f.ravens.act("thr_home", { action: "reply", id, text: oldBody });
  const { body } = f.output().at(-1);
  expect(body).toContain("card 1");
  expectPlainWords([body]);
  const sentAt = f.clock();
  appendHistory(f.db, { questId: f.quest, kind: "raven-reply", at: sentAt + 1, detail: { id, body: oldBody } });
  writeFileSync(f.failFlag, "");
  await f.poll();
  await expect(f.ravens.act("thr_home", { action: "reply", id, text: "The answer did not go out." })).rejects.toThrow(/exit 3/);
  const { rows } = await f.harness.behavior.callRpc("quest.history", { questId: f.quest }) as { rows: { label: string; text: string; caption?: string }[] };
  expect(rows.slice(0, 3)).toMatchObject([
    { label: "Raven reply failed", text: "The answer did not go out.", caption: expect.stringContaining("Check the source chat") },
    { label: "Raven reply · delivery not recorded", text: expect.stringContaining("card 1") },
    { label: "Raven reply sent", text: body },
  ]);
  expectPlainWords(rows.flatMap(({ label, text, caption }) => [label, text, caption ?? ""]));
  expect(await f.harness.behavior.callRpc("quest.view", { questId: f.quest })).toMatchObject({ outcome: { at: sentAt, summary: body } });
});

it("replies when a raven is set aside and relays the home Keeper's reply to a later follow-up", async () => {
  f.makeQuest("home", "thr_home");
  await f.load();
  f.page([]); await f.poll();
  f.page([f.wire("raven")]); await f.poll();
  const [id] = f.ids();
  await f.settings.write({ ravenLineChars: 35, ravenReplyChars: 150 }, null);
  await f.ravens.act("thr_home", { action: "aside", id, text: "Duplicate of another check.\n" + "x".repeat(100) });
  expect(f.output()).toContainEqual(expect.objectContaining({ ravenId: id, target: sourceThread,
    body: expect.stringMatching(/^Set aside: Duplicate of another check\. x+\.\nReply here if you want it done anyway\.$/) }));
  f.page([f.answer("follow", "Please check it anyway", { ravenIds: [id] })]);
  await f.poll();
  const [wake] = await f.wakes();
  expect(wake.threadId).toBe("thr_home");
  expect(JSON.stringify(wake.input)).toContain(`Follow-up to raven ${id}`);
  const text = "I will check. " + "More detail. ".repeat(40);
  await f.idle(wake.threadId, text, wake.input);
  expect(f.output().at(-1)).toMatchObject({ ravenId: id, target: sourceThread, body: expect.stringMatching(/^I will check\..+…$/) });
  expect(f.output().at(-1).text.length).toBeLessThanOrEqual(150);
});

it("limits Keeper relays per raven and does not forward mixed output", async () => {
  const id = await routedRaven();
  await f.settings.write({ ravenPerHour: 2 }, null);
  await f.wakes();
  f.page([f.answer("one", "Extra context for the fixture", { ravenIds: [id] })]); await f.poll();
  const [mixed] = await f.wakes();
  await f.idle(mixed.threadId, "Do not forward mixed text", [...mixed.input, { type: "text", text: "BB-only input", mentions: [] }]);
  f.page([f.answer("two", "One more thought", { ravenIds: [id] })]); await f.poll();
  const [limited] = await f.wakes();
  await f.idle(limited.threadId, "Do not forward above the rate", limited.input);
  expect(f.output().filter(row => row.body && !row.quest)).toEqual([
    expect.objectContaining({ target: sourceThread, body: expect.stringContaining("in bb") }),
  ]);
});

it.each([null, "subagent"])("does not relay stale or nested assistant text (%s) or duplicate an explicit home Keeper reply", async subagent => {
  const id = await routedRaven();
  await f.wakes();
  f.page([f.answer("one", "Extra context for the fixture", { ravenIds: [id] })]); await f.poll();
  const [wake] = await f.wakes();
  await f.idle(wake.threadId, "Private output", wake.input, subagent && "Private output", subagent ?? undefined);
  expect(f.output().filter(row => row.body && !row.quest)).toEqual([
    expect.objectContaining({ target: sourceThread, body: expect.stringContaining("in bb") }),
  ]);

  f.db.prepare("UPDATE quests SET state = 'closed' WHERE quest_id = ?").run(f.quest);
  f.page([f.answer("two", "A follow-up for home", { ravenIds: [id] })]); await f.poll();
  const [atHome] = await f.wakes();
  expect(atHome.threadId).toBe("thr_home");
  await f.ravens.act("thr_home", { action: "reply", id, text: "Reply sent from the home Keeper." });
  await f.idle(atHome.threadId, "Already sent the reply.", atHome.input);
  expect(f.output().filter(row => row.body && !row.quest)).toHaveLength(2);
  expect(f.output().at(-1)).toMatchObject({ target: sourceThread, body: "Reply sent from the home Keeper." });
});

it("does not turn setting aside a raven without a reply thread into a top-level post", async () => {
  f.makeQuest("home", "thr_home");
  await f.load();
  f.page([]); await f.poll();
  f.page([f.wire("no-thread", { replyThread: undefined })]); await f.poll();
  const [id] = f.ids();
  await f.ravens.act("thr_home", { action: "aside", id, text: "No reply thread." });
  expect(readRaven(f.db, id)?.outcome).toBe("set aside");
  expect(f.output()).toEqual([{ ack: id, link: sourceThread }]);
});

it("does not let the adapter's offered handles hide another open offer", async () => {
  const id = await routedRaven();
  const first = f.asks.create("thr_quest", draft), second = f.asks.create("thr_quest", draft);
  await f.poll();

  f.page([f.answer("answer", "2", { ravenIds: [id], ravenAskHandles: [1, 1] })]);
  await f.poll();

  expect(f.asks.get(first.id)?.answer).toBeNull();
  expect(f.asks.get(second.id)?.answer).toBeNull();
  expect(f.output().at(-1)).toMatchObject({ target: sourceThread, body: expect.stringContaining("Copy the reply line from the card you mean") });
  expect(f.db.prepare("SELECT count(*) FROM outbox WHERE kind = 'raven-context'").pluck().get()).toBe(0);
});

it("counts an open ask that only fit as a link to bb", async () => {
  const id = await routedRaven();
  await f.settings.write({ ravenReplyChars: 400 }, null);
  const first = f.asks.create("thr_quest", draft);
  await f.poll();
  const long = f.asks.create("thr_quest", { ...draft, question: "x".repeat(600) });
  await f.poll();
  expect(f.output().at(-1)).toMatchObject({ target: sourceThread, body: "Open the question in bb.", asks: [] });

  f.page([f.answer("bare", "1", { ravenIds: [id] })]);
  await f.poll();
  expect(f.asks.get(first.id)?.answer).toBeNull();
  expect(f.asks.get(long.id)?.answer).toBeNull();
  expect(f.output().at(-1)).toMatchObject({ target: sourceThread, body: expect.stringContaining("Copy the reply line from the card you mean") });
});

it("replays a choice, an early reply, and a close without forwarding the duplicate numbers", async () => {
  const { quest, keeper } = await (async () => {
    f.makeQuest("home", "thr_home");
    await f.load();
    f.page([]); await f.poll();
    f.page([f.wire("founding")]); await f.poll();
    await f.configure(`ravenSource=${f.reader}`, `ravenReply=${f.writer}`);
    return f.startFrom(f.ids()[0]);
  })();
  const id = f.ids()[0], threadId = keeper.threadId;
  const title = "Suggest five titles";
  const first = f.asks.create(threadId, { ...draft, question: "Keep or skip the note?", options: [
    { label: "Keep", detail: "Keep the note." }, { label: "Skip", detail: "Do not save it." },
  ] });
  const numbered = (idempotency: string, value: string, at = f.clock() + 1) =>
    f.answer(idempotency, value, { ravenIds: [id], at });
  await f.poll();
  f.page([numbered("choose", "1")]); await f.poll();
  expect(f.asks.get(first.id)?.answer?.text).toBe("Keep");
  const unknown = "572146d8-9a49-4deb-9fa6-8e2a7b5fb599";
  const early = numbered("early", "2");
  const summary = `Finished \`${quest.questId}\` with \`${threadId}\` (ask \`${first.id}\` v1). Reference ${unknown}.\n::tavern-ask{id="${first.id}"}`;
  await f.call(threadId, "close", { summary, notDone: "None.", doneWhen: [] });
  f.page([]); await f.poll();
  const close = f.asks.list(quest.questId).find(ask => ask.question === "Close this quest?")!;
  const offered = f.output().flatMap(row => row.asks ?? []).find(ask => ask.handle === 2);
  expect(offered).toMatchObject({ question: "Close this quest?", options: [{ recommended: true }, { recommended: false }] });
  expect(offered.why).toBe(`Finished Story titles with ${keeper.name} (card 1). Reference the earlier record.`);
  f.page([early]); await f.poll();
  expect(f.output().at(-1).body).toBe(`Your "2" came before card 2 was sent, so I didn't use it. Reply again to answer card 2.`);

  f.page([numbered("close", "1")]); await f.poll();
  expect(f.asks.get(close.id)?.answer?.text).toBe("Close");
  const closeAnswer = (await f.wakes()).find(({ input }) =>
    input?.some(row => row.type === "text" && row.text.includes("Answer to “Close this quest?”")));
  await f.harness.behavior.callRpc("quest.close", { questId: quest.questId, summary, notDone: "None.", doneWhen: [] });
  if (closeAnswer) await f.idle(threadId, `Quest ${quest.questId} is now closed (ask ${close.id} v1)`, closeAnswer.input);
  f.page([numbered("again", "2")]); await f.poll();
  expect(f.output().at(-1).body).toBe("Card 2 is already answered: Close.");
  expect(f.output().filter(row => row.body?.startsWith("Story titles has ended."))).toEqual([
    expect.objectContaining({ body: `Story titles has ended.\nFinished Story titles with ${keeper.name} (card 1). Reference the earlier record.` }),
  ]);
  expect(f.output().filter(row => row.body === "Card 2 answered: Close.")).toHaveLength(1);
  expect(f.db.prepare("SELECT count(*) FROM outbox WHERE kind = 'raven-context'").pluck().get()).toBe(0);
});

it("prefers the sole open offer over a previously answered offer", async () => {
  const id = await routedRaven();
  const first = f.asks.create("thr_quest", draft), second = f.asks.create("thr_quest", draft);
  await f.poll();
  f.asks.answer(first.id, 1, { action: "option", option: 1 });

  f.page([f.answer("answer", "2", { ravenIds: [id], ravenAskHandles: [1, 2] })]);
  await f.poll();

  expect(f.asks.get(first.id)?.answer).toMatchObject({ option: 1, surface: "card" });
  expect(f.asks.get(second.id)?.answer).toMatchObject({ option: 2, surface: "slack" });
});

it.each([false, true])("refuses a second bare answer across polls: %s", async acrossPolls => {
  const id = await routedRaven();
  const ask = f.asks.create("thr_quest", draft);
  await f.poll();
  const first = f.answer("first", "let’s use Beta, please", { ravenIds: [id], ravenAskHandles: [1] });
  if (acrossPolls) {
    f.page([first]); await f.poll();
  }

  f.page([first, f.answer("second", "please use Alpha", { ravenIds: [id], ravenAskHandles: [1] })]);
  await f.poll();

  expect(f.asks.get(ask.id)?.answer).toMatchObject({ option: 2, text: "Beta", surface: "slack" });
  expect(f.output().filter(row => row.body === "Card 1 is already answered: Beta.")).toHaveLength(1);
  expect(f.db.prepare("SELECT count(*) FROM outbox WHERE kind = 'raven-context'").pluck().get()).toBe(0);
});

it.each([
  { state: "answered", refusal: "Card 1 is already answered: Beta." },
  { state: "withdrawn", refusal: "Card 1 was withdrawn:" },
  { state: "closed", refusal: "This quest is closed, so the card can't take another answer." },
  { state: "disabled", refusal: "Raven questions are turned off." },
  { state: "early", refusal: 'Your "1" came before card 1 was sent' },
])("uses the existing refusal for a bare reply to a $state offer", async ({ state, refusal }) => {
  const id = await routedRaven();
  const ask = f.asks.create("thr_quest", draft);
  await f.poll();
  if (state === "answered") f.asks.answer(ask.id, 1, { action: "option", option: 2 });
  if (state === "withdrawn") f.asks.withdraw("thr_quest", ask.id, 1, "Changed plans.");
  if (state === "closed") f.db.prepare("UPDATE quests SET state = 'closed' WHERE quest_id = ?").run(f.quest);
  if (state === "disabled") await f.settings.write({ ravenPushAsks: "off" }, null);
  const at = state === "early" ? f.clock() : f.clock() + 1;

  f.page([f.answer("answer", "1", { ravenIds: [id], at })]);
  await f.poll();

  expect(f.asks.get(ask.id)?.answer).toEqual(state === "answered" ? expect.objectContaining({ option: 2, surface: "card" }) : null);
  expect(f.output().filter(row => row.text?.includes(refusal))).toHaveLength(1);
  expect(f.db.prepare("SELECT count(*) FROM outbox WHERE kind = 'raven-context'").pluck().get()).toBe(0);
});

it("does not post an otherwise empty reply containing only a card directive", async () => {
  const id = await routedRaven();
  const ask = f.asks.create("thr_quest", draft);
  await f.poll();
  const count = f.output().length;
  const response = await f.ravens.act("thr_home", { id, action: "reply", text: `::tavern-ask{id="${ask.id}"}` });
  expect(response).toEqual({ sent: false });
  expect(f.output()).toHaveLength(count);
});

it("explains unknown card and option numbers without recording an answer", async () => {
  const id = await routedRaven();
  const ask = f.asks.create("thr_quest", draft);
  await f.poll();
  f.page([f.answer("unknown-card", `raven@tavern ${id}.3 1`), f.answer("unknown-option", "3", { ravenIds: [id] })]);
  await f.poll();
  expect(f.output().slice(-2).map(row => row.body)).toEqual([
    "I can't find card 3 in this chat. Check the card number and try again.",
    "Card 1 has no option 3. Reply with one of the numbers on the card.",
  ]);
  expect(f.asks.get(ask.id)?.answer).toBeNull();
  expect(f.db.prepare("SELECT count(*) FROM outbox WHERE kind = 'raven-context'").pluck().get()).toBe(0);
});

it("keeps an addressed option outside the raven thread as context", async () => {
  const id = await routedRaven();
  const ask = f.asks.create("thr_quest", draft);
  await f.poll();

  f.page([f.answer("outside", `raven@tavern ${id} 2`, { replyThread: undefined, link: "https://chat.example/notes/44" })]);
  await f.poll();

  expect(f.asks.get(ask.id)?.answer).toBeNull();
  expect(f.db.prepare("SELECT payload FROM outbox WHERE kind = 'raven-context'").pluck().all()).toEqual([
    expect.stringContaining("approves nothing):\n2"),
  ]);
});

it("wakes a replacement Keeper with context, acknowledging each reply link only once", async () => {
  f.makeQuest("home", "thr_home");
  await f.load();
  f.page([]); await f.poll();
  f.page([f.wire("raven")]); await f.poll();
  const [id] = f.ids();
  await f.ravens.act("thr_home", { action: "route", id, quest: f.quest });
  const oldName = readSlot(f.db, f.quest)!.name;
  expect(replaceKeeper(f.db, f.quest, 1, "thr_replacement", "Fixture replacement", f.clock()).slot.name).not.toBe(oldName);
  const link = "https://chat.example/replies/43", outside = "https://chat.example/notes/44";
  f.page([f.answer("unbound", `${oldName}, please read this`, { ravenIds: [id], link }),
    f.answer("outside", `raven@tavern ${id} more context`, { replyThread: undefined, link: outside })]);
  await f.poll();
  // Even after the reader forgets an item, the outbox must not enqueue or acknowledge it twice.
  f.db.prepare("DELETE FROM raven_seen WHERE item_id IN ('unbound', 'outside')").run();
  await f.poll();
  const sent = await f.wakes();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ threadId: "thr_replacement", input: [
    { type: "text", visibility: "agent-only" },
    { text: expect.stringContaining(`${oldName}, please read this`), visibility: "agent-only" },
    { text: expect.stringContaining("more context"), visibility: "agent-only" },
  ] });
  expect(JSON.stringify(sent[0].input[1])).toContain("approves nothing");
  expect(f.db.prepare("SELECT count(*) FROM consent_uses").pluck().get()).toBe(0);
  expect(f.output().filter(row => row.ack)).toEqual([{ ack: id, link: sourceThread }, { ack: id, link }, { ack: id, link: outside }]);
});

it.each([true, false])("routes a closed quest's follow-up only if home is available (%s)", async available => {
  const home = available ? f.makeQuest("home", "thr_home") : undefined;
  await f.load();
  f.page([]); await f.poll();
  f.page([f.wire("raven")]); await f.poll();
  const [id] = f.ids();
  expect(routeRaven(f.db, id, f.quest)).toBe(true);
  f.db.prepare("UPDATE quests SET state = 'closed', title = 'Check the raft' WHERE quest_id = ?").run(f.quest);
  const link = "https://chat.example/replies/45";
  f.page([f.answer("follow", "One more thought", { ravenIds: [id], link })]);
  await f.poll();
  const wakes = f.db.prepare("SELECT quest_id AS questId, payload FROM outbox WHERE kind = 'raven-context'").all();
  const sent: string[] = [];
  await sweepOutbox(f.db, async ({ threadId }) => {
    sent.push(threadId);
    return {} as never;
  }, TAVERN, f.clock);
  if (available) {
    expect(wakes).toEqual([{ questId: home, payload: expect.stringContaining('Quest "Check the raft" is closed.') }]);
    expect(sent).toEqual(["thr_home"]);
    expect(f.output().filter(row => row.ack)).toEqual([{ ack: id, link: sourceThread }, { ack: id, link }]);
  } else {
    expect(wakes).toEqual([]);
    expect(sent).toEqual([]);
    expect(f.output().filter(row => row.ack)).toEqual([{ ack: id, link: sourceThread }]);
  }
  expect(replies().map(row => row.body)).toEqual(['Routed to Ada (quest "quest").']);
  expect(readRaven(f.db, id)).toMatchObject({ questId: f.quest, outcome: "routed" });
});

it("accepts a number and own words, rejects an answer to a withdrawn card and holds pushes while paused", async () => {
  f.makeQuest("home", "thr_home");
  await f.load();
  f.page([]); await f.poll();
  f.page([f.wire("raven")]); await f.poll();
  const [id] = f.ids();
  await f.ravens.act("thr_home", { action: "route", id, quest: f.quest });
  const first = f.asks.create("thr_quest", draft), second = f.asks.create("thr_quest", draft), closed = f.asks.create("thr_quest", draft);
  setGlobalPause(f.db, true, f.clock());
  await f.poll();
  expect(f.output().filter(row => row.asks?.length)).toHaveLength(0);
  setGlobalPause(f.db, false);
  await f.poll();
  expect(f.output().filter(row => row.asks?.length)).toHaveLength(3);
  f.asks.withdraw("thr_quest", closed.id, 1, "Changed plans.");
  f.page([f.answer("first", `${id}.1 1`), f.answer("second", `${id}.2 Both suites, please`),
    f.answer("closed", `${id}.3 2`)]);
  await f.poll();
  expect(f.asks.get(first.id)?.answer).toMatchObject({ option: 1, text: "Alpha", surface: "slack" });
  expect(f.asks.get(second.id)?.answer).toMatchObject({ text: "Both suites, please", surface: "slack" });
  expect(f.asks.get(closed.id)).toMatchObject({ status: "withdrawn", answer: null });
});

function heldAsk(kind: "send" | "production") {
  const match = { kind, target: "fixture", effects: [{ kind, target: "fixture" }], act: { type: "shell", source: "Never transmit this command", cwd: "/tmp" } };
  f.db.prepare(`INSERT INTO held_acts (id, quest_id, actor_thread_id, kind, exact_act, target, approver, state)
    VALUES (?, ?, 'thr_quest', ?, ?, 'fixture', 'user', 'waiting')`).run(kind, f.quest, kind, JSON.stringify(match));
  return insertAsk(f.db, { ...draft, questId: f.quest, threadId: "thr_quest", asker: "Ada",
    version: 1, createdAt: f.clock(), defaultAt: null, heldActId: kind });
}

it("requires a numbered reply when a close and held send card are open in the same raven thread", async () => {
  const id = await routedRaven();
  await f.call("thr_quest", "close", { summary: "Fixture", notDone: "Unfinished", doneWhen: [] });
  const [close] = f.asks.list(f.quest);
  await f.poll();
  const send = heldAsk("send");
  await f.poll();
  expect(f.output().at(-1)).toMatchObject({ target: sourceThread, body: "Open the card in bb to decide." });

  f.page([f.answer("bare", "1", { ravenIds: [id] })]);
  await f.poll();
  expect(f.asks.get(close.id)?.answer).toBeNull();
  expect(f.asks.get(send.id)?.answer).toBeNull();
  expect(readDelivery(f.db, `ask-effect:${close.id}`)).toBeUndefined();
  expect(f.output().at(-1)).toMatchObject({ target: sourceThread, body: expect.stringContaining("Copy the reply line from the card you mean") });

  f.page([f.answer("numbered", `${id}.1 1`)]);
  await f.poll();
  expect(f.asks.get(close.id)?.answer).toMatchObject({ option: 1, text: "Close", surface: "slack" });
  expect(readDelivery(f.db, `ask-effect:${close.id}`)).toMatchObject({ kind: "ask-effect" });
  expect(f.asks.get(send.id)?.answer).toBeNull();
});

it("never publishes production cards, and lets no exact act be answered from Slack", async () => {
  const id = await routedRaven();
  const production = heldAsk("production"), send = heldAsk("send");
  await f.poll(); await f.poll();
  const posts = f.output().filter(row => row.text && !row.quest);
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ text: expect.stringContaining(`#ask-${send.id}`), asks: [] });
  expect(JSON.stringify(posts)).not.toMatch(/Never transmit|production/);
  expect(() => f.asks.answer(production.id, 1, { action: "words", text: "approve" }, "slack")).toThrow(/needs you in bb/);
  expect(f.db.prepare("SELECT state FROM held_acts WHERE id = 'production'").pluck().get()).toBe("waiting");

  f.page([f.answer("held", "bEtA", { ravenIds: [id], ravenAskHandles: [] }),
    f.answer("held-loose", "Please go with Beta", { ravenIds: [id], ravenAskHandles: [] })]);
  await f.poll();
  expect(f.output().filter(row => row.body === "This card needs you in bb.")).toHaveLength(2);
  expect(f.asks.get(send.id)?.answer).toBeNull();
  expect(f.db.prepare("SELECT state FROM held_acts WHERE id = 'send'").pluck().get()).toBe("waiting");
  expect(f.db.prepare("SELECT count(*) FROM outbox WHERE kind IN ('answer', 'raven-context')").pluck().get()).toBe(0);
});
