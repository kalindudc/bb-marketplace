import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { applyWorkFact } from "../../src/store/work.ts";

async function fixture(run: (f: ReturnType<typeof setup>) => Promise<void>) {
  vi.useFakeTimers();
  const f = setup();
  try { await run(f); } finally { await f.harness.lifecycle.dispose(); vi.useRealTimers(); }
}

it("plans a PR and its dependent deployment when both omit track", () => fixture(async ({ questId, db, call }) => {
  const items = [
    { id: "pr-scaling", kind: "pr", forge: "github", title: "Support scaling overrides" },
    { id: "deploy-scaling", kind: "deploy", dependsOn: ["pr-scaling"], title: "Deploy scaling overrides" },
  ];
  expect(JSON.parse(await call("work", { action: "plan", items }) as string)).toEqual({ items: ["pr-scaling", "deploy-scaling"] });
  const ledger = JSON.parse(await call("ledger", { section: "work" }) as string);
  expect(ledger.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "pr-scaling", forge: "github", url: null, track: "Unassigned", kind: "pr" }),
    expect.objectContaining({ id: "deploy-scaling", track: "Unassigned", kind: "deploy", dependsOn: [expect.objectContaining({ item: "pr-scaling" })] }),
  ]));
  expect(db.prepare("SELECT COUNT(*) FROM work_items WHERE quest_id = ?").pluck().get(questId)).toBe(2);
}));

it("gives an exact register call when a Keeper puts a PR URL in a plan", () => fixture(async ({ call, db, questId }) => {
  const url = "https://github.com/example/app/pull/7";
  const fields = { id: "pr-7", kind: "pr", title: "Add a route", track: "Open" };
  const input = { action: "plan", items: [{ ...fields, forge: "github", url }] };
  const next = { action: "register", id: fields.id, forge: "github", url, items: [fields] };
  await expect(call("work", input)).rejects.toThrow(`Call this tool with ${JSON.stringify(next)}`);
  expect(db.prepare("SELECT COUNT(*) FROM work_items WHERE quest_id = ?").pluck().get(questId)).toBe(0);
}));

it("plans a PR with its forge before the draft has a URL", () => fixture(async ({ call }) => {
  const input = { action: "plan", items: [{ id: "pr-route", kind: "pr", title: "Add a route", track: "Open", forge: "github" }] };
  expect(JSON.parse(await call("work", input) as string)).toEqual({ items: ["pr-route"] });
  const ledger = JSON.parse(await call("ledger", { section: "work" }) as string);
  expect(ledger.items).toMatchObject([{ id: "pr-route", forge: "github", url: null }]);
}));

function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  const keeper = makeThreadResponse({ id: "thr_keeper", providerId: "pi" });
  const { questId } = createQuest(db, { kind: "quest", title: "Build", mandate: "Test",
    keeper: { name: "Wren", threadId: keeper.id } }, 0);
  const call = (tool: string, params: object) =>
    harness.behavior.callAgentTool(`tavern_${tool}`, params, { threadId: keeper.id });
  const rpc = (method: string, params: object) => harness.behavior.callRpc(method, params);
  const state = () => db.prepare("SELECT state FROM quests WHERE quest_id = ?").pluck().get(questId);
  const sweep = async () => {
    const ctrl = new AbortController();
    const running = harness.inspection.registrations.services.find(service => service.name === "outbox")!.start(ctrl.signal);
    await vi.advanceTimersByTimeAsync(0);
    ctrl.abort();
    await running;
  };
  return { db, harness, questId, keeper, call, rpc, state, sweep };
}

it("unblocks and matches a structured wake exactly once in a 200-item quest", () => fixture(async ({ db, questId, call }) => {
  for (let n = 0; n < 4; n++) await call("work", { action: "plan", items: Array.from({ length: 50 }, (_, i) => {
    const id = `W${n * 50 + i}`;
    return { id, title: id, track: n === 0 ? "A" : "B",
      ...(id === "W199" && { dependsOn: ["W0", "W1"] }) };
  }) });
  await call("wake", { action: "schedule", when: { kind: "work-item", item: "W1", is: "merged" }, note: "Review track B" });
  const page = JSON.parse(String(await call("ledger", { section: "work", track: "B", state: "planned" })));
  expect(page.total).toBe(150);
  expect(page.items).toHaveLength(20);
  expect(page.nextOffset).toBe(20);
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(32_000);
  const later = JSON.parse(String(await call("ledger", { section: "work", track: "B", offset: page.nextOffset })));
  expect(later.items[0].id).not.toBe(page.items[0].id);
  const unblocked = () => db.prepare("SELECT count(*) FROM history WHERE kind = 'work-unblocked'").pluck().get();
  applyWorkFact(db, questId, "W0", "merged", Date.now(), 5_000);
  expect(unblocked()).toBe(0);
  applyWorkFact(db, questId, "W1", "merged", Date.now(), 5_000);
  applyWorkFact(db, questId, "W1", "merged", Date.now(), 5_000);
  expect(unblocked()).toBe(1);
  expect(db.prepare("SELECT matched_at FROM wakes").pluck().get()).toBeGreaterThan(0);
  await expect(call("work", { action: "update", items: [{ id: "W0", dependsOn: ["W199"] }] })).rejects.toThrow(/cycle/i);
  await expect(call("work", { action: "update", id: "W0", state: "merged" })).rejects.toThrow();
  await expect(call("work", { action: "update", items: [{ id: "W0", dependsOn: ["missing"] }] })).rejects.toThrow(/unknown work dependency/i);
  await call("work", { action: "plan", items: [{ id: "P1", title: "Planned draft", track: "C", forge: "github" }] });
  expect(db.prepare("SELECT forge, url FROM work_items WHERE id = 'P1'").get()).toEqual({ forge: "github", url: null });
  const url = "https://github.com/example/app/pull/9";
  const item = { id: "P2", title: "Named PR", track: "C" };
  await expect(call("work", { action: "plan", items: [{ ...item, forge: "github", url }] })).rejects.toThrow(
    `Call this tool with ${JSON.stringify({ action: "register", id: item.id, forge: "github", url, items: [item] })}`);
  expect(db.prepare("SELECT 1 FROM work_items WHERE id = 'P2'").get()).toBeUndefined();
}));

it("shows each evidence kind, keeps one open card and closes only for Close", () => fixture(async ({ db, questId, call, rpc, state, sweep }) => {
  const criteria = [
    { id: "ship", evidence: "W1", label: "met, Ship merged" },
    { id: "deploy", evidence: "W2", label: "met, Deploy deployed" },
    { id: "check", evidence: "verdict", label: "met, checked by a Warden on other" },
    { id: "miss", evidence: "made up", label: "not met" },
  ];
  for (const [basedOn, { id }] of criteria.entries()) await call("plan", { basedOn, section: "doneWhen", id, text: `Criterion ${id}` });
  await call("work", { action: "plan", items: [{ id: "W1", title: "Ship", track: "A" }, { id: "W2", title: "Deploy", track: "A", kind: "deploy" }] });
  applyWorkFact(db, questId, "W1", "merged", Date.now(), 5_000);
  applyWorkFact(db, questId, "W2", "deployed", Date.now(), 5_000);
  db.prepare(`INSERT INTO verdicts (id, quest_id, checker_thread_id, maker_thread_id, commit_sha, checker_model_family,
    maker_model_family, result, evidence, maker_confirmed)
    VALUES ('verdict', ?, 'thr_warden', 'thr_smith', ?, 'other', 'test', 'verified', '[]', 1)`).run(questId, "a".repeat(40));
  const input = { summary: "Shipped", notDone: "One criterion", doneWhen: criteria.map(({ id, evidence }) => ({ id, evidence })) };
  await call("close", input);
  await call("close", input);
  expect(state()).toBe("open");
  const asks = await rpc("ask.list", { questId }) as { id: string; version: number; why: string; recommendation: number; options: { label: string }[] }[];
  expect(asks).toHaveLength(1);
  for (const { label } of criteria) expect(asks[0].why).toContain(label);
  expect(asks[0].options[asks[0].recommendation - 1].label).toBe("Keep open");
  await rpc("ask.answer", { id: asks[0].id, version: asks[0].version, answer: { action: "option", option: 1 } });
  await sweep();
  expect(state()).toBe("closed");
}));

it("shows the Warden and family, recommends re-checking an earlier head, and accepts the new verdict", () => fixture(async ({ db, questId, keeper, harness, call, rpc, state, sweep }) => {
  harness.sdk.stub("threads.get", async () => keeper);
  const checked = "a".repeat(40), current = "b".repeat(40);
  db.prepare(`INSERT INTO workers (thread_id, quest_id, job, name, model_family, state)
    VALUES ('thr_warden', ?, 'warden', 'Juniper', 'gpt', 'released')`).run(questId);
  const verdict = db.prepare(`INSERT INTO verdicts (id, quest_id, checker_thread_id, maker_thread_id, commit_sha,
    checker_model_family, maker_model_family, result, evidence, maker_confirmed)
    VALUES (?, ?, 'thr_warden', 'thr_keeper', ?, 'gpt', 'gpt', 'verified', '[]', 1)`);
  await call("plan", { basedOn: 0, section: "doneWhen", id: "check", text: "The readings are checked" });
  await call("work", { action: "plan", items: [{ id: "report", title: "Field report", track: "A" }, { id: "another", title: "Another PR", track: "B" }] });
  for (const id of ["report", "another"]) applyWorkFact(db, questId, id, "merged", Date.now(), null);
  const observed = db.prepare(`INSERT INTO forge_events (quest_id, item, event_id, kind, observed_at, at, actor, summary, text, woke, change_head)
    VALUES (?, ?, ?, 'state-open', ?, ?, '', '', '', 0, ?)`);
  observed.run(questId, "report", "old", 1, 1, checked);
  observed.run(questId, "another", "unrelated", 4, 4, "c".repeat(40));
  const close = async (evidence: string) => {
    await call("close", { summary: "Checked the readings", notDone: "None", doneWhen: [{ id: "check", evidence }] });
    const [card] = await rpc("ask.list", { questId }) as { id: string; version: number; why: string; recommendation: number }[];
    return card;
  };
  verdict.run("first", questId, checked);
  const sameFamily = await close("first");
  expect(sameFamily).toMatchObject({ recommendation: 1 });
  expect(sameFamily.why).toContain("checked by Juniper on gpt (same model family as the maker)");
  expect(sameFamily.why).not.toMatch(/\bfirst\b|^check:/m);
  observed.run(questId, "report", "new", 2, 2, current);
  const stale = await close("first");
  expect(stale).toMatchObject({ recommendation: 2 });
  expect(stale.why).toContain("met, but checked an earlier commit (aaaaaaaaa), not the current head bbbbbbbbb");
  expect(await rpc("quest.view", { questId })).toMatchObject({ progress: { doneWhen: [{ backing: { checker: "Juniper",
    family: "gpt", sameFamily: true, currentHead: current } }] } });
  verdict.run("again", questId, current);
  const rechecked = await close("again");
  expect(rechecked).toMatchObject({ recommendation: 1 });
  expect(rechecked.why).toContain("checked by Juniper on gpt (same model family as the maker)");
  expect(rechecked.why).not.toContain("earlier commit");

  await rpc("ask.answer", { id: rechecked.id, version: rechecked.version, answer: { action: "option", option: 2 } });
  await call("work", { action: "back", id: "check", value: "first" });
  await call("work", { action: "auto-close", value: "all-done-when" });
  const [{ id, version }] = await rpc("ask.list", { questId }) as { id: string; version: number }[];
  await rpc("ask.answer", { id, version, answer: { action: "option", option: 1 } });
  await sweep();
  expect(state()).toBe("open");
  await call("work", { action: "back", id: "check", value: "again" });
  await sweep();
  expect(state()).toBe("closed");
}));

it.each([
  { name: "all backed with terminal work", hasCriterion: true, unfinished: false, drop: false, recommendation: 1 },
  { name: "all backed and reverted work is finished", hasCriterion: true, unfinished: false, drop: false, recommendation: 1, reverted: true },
  { name: "reverted work is not evidence", hasCriterion: true, unfinished: false, drop: false, recommendation: 2, reverted: true, evidence: "W3" },
  { name: "unfinished work", hasCriterion: true, unfinished: true, drop: false, recommendation: 2 },
  { name: "no criteria", hasCriterion: false, unfinished: false, drop: false, recommendation: 1 },
  { name: "drop", hasCriterion: true, unfinished: false, drop: true, recommendation: 2 },
])("recommends $recommendation for $name", ({ hasCriterion, unfinished, drop, recommendation, reverted, evidence }) => fixture(async ({ db, questId, call, rpc }) => {
  if (hasCriterion) await call("plan", { basedOn: 0, section: "doneWhen", id: "ship", text: "Ship it" });
  await call("work", { action: "plan", items: [
    { id: "W1", title: "Ship", track: "A" }, ...(unfinished ? [{ id: "W2", title: "Pending", track: "B" }] : []),
    ...(reverted ? [{ id: "W3", title: "Reverted change", track: "C" }] : []),
  ] });
  applyWorkFact(db, questId, "W1", "merged", Date.now(), null);
  if (reverted) applyWorkFact(db, questId, "W3", "reverted", Date.now(), null);
  await call("close", { drop, summary: "Fixture", notDone: "None", doneWhen: hasCriterion ? [{ id: "ship", evidence: evidence ?? "W1" }] : [] });
  expect(await rpc("ask.list", { questId })).toMatchObject([{ recommendation }]);
}));

it("will not revise the auto-close criteria until the owner sees and confirms the old and new lists", () => fixture(async ({ db, questId, call, rpc, state, sweep }) => {
  await call("plan", { basedOn: 0, section: "doneWhen", id: "ship", text: "Ship the whole feature, tested" });
  await call("work", { action: "auto-close", value: "all-done-when" });
  const open = () => rpc("ask.list", { questId }) as Promise<{ id: string; version: number; why: string; question: string }[]>;
  const answer = (ask: { id: string; version: number }, option: number) =>
    rpc("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option } });
  await answer((await open())[0], 1);
  await sweep();

  const change = { basedOn: 1, section: "doneWhen", id: "ship", text: "W9 is merged" };
  await call("plan", change);
  const [proposal] = await open();
  expect(proposal).toMatchObject({ question: "Change the auto-close criteria?" });
  expect(proposal.why).toMatch(/Current[\s\S]*Ship the whole feature, tested[\s\S]*Proposed[\s\S]*W9 is merged/);
  expect(db.prepare("SELECT done_when FROM plans WHERE quest_id = ?").pluck().get(questId)).toContain("Ship the whole feature, tested");
  await call("work", { action: "plan", items: [{ id: "W9", title: "Typo fix", track: "Z" }] });
  applyWorkFact(db, questId, "W9", "merged", Date.now(), 5_000);
  await sweep();
  expect(state()).toBe("open");
  await answer(proposal, 2);
  await sweep();
  expect(state()).toBe("open");
  expect(db.prepare("SELECT done_when FROM plans WHERE quest_id = ?").pluck().get(questId)).toContain("Ship the whole feature, tested");

  await call("plan", change);
  const [revised] = await open();
  await answer(revised, 1);
  await sweep();
  expect(db.prepare("SELECT done_when FROM plans WHERE quest_id = ?").pluck().get(questId)).toContain("W9 is merged");
  await call("work", { action: "back", id: "ship", value: "W9" });
  await sweep();
  expect(state()).toBe("closed");
}));

it("does not enable auto-close for a list changed while its confirmation was open", () => fixture(async ({ db, questId, call, rpc, sweep }) => {
  await call("plan", { basedOn: 0, section: "doneWhen", id: "ship", text: "Ship the feature" });
  await call("work", { action: "auto-close", value: "all-done-when" });
  const [ask] = await rpc("ask.list", { questId }) as { id: string; version: number; why: string }[];
  await call("plan", { basedOn: 1, section: "doneWhen", id: "ship", text: "Just start" });
  await rpc("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option: 1 } });
  await sweep();
  expect(db.prepare("SELECT auto_close FROM quests WHERE quest_id = ?").pluck().get(questId)).toBeNull();
  expect(ask.why).toContain("Ship the feature");
}));

it("uses only an exact option in the close card's own-words path", () => fixture(async ({ questId, call, rpc, state, sweep }) => {
  await call("close", { summary: "Fixture", notDone: "None", doneWhen: [] });
  const [ask] = await rpc("ask.list", { questId }) as { id: string; version: number }[];
  const answer = (text: string) => rpc("ask.answer", { id: ask.id, version: ask.version, answer: { action: "words", text } });
  for (const text of ["please close it", "don't close it yet"]) await expect(answer(text)).rejects.toThrow(/exact|number/i);
  await sweep();
  expect(state()).toBe("open");
  await answer("Close");
  await sweep();
  expect(state()).toBe("closed");
}));

it("asks before enabling auto-close and treats menu Close as the approval", () => fixture(async ({ db, questId, call, rpc, state }) => {
  await call("work", { action: "auto-close", value: "all-done-when" });
  expect(db.prepare("SELECT auto_close FROM quests WHERE quest_id = ?").pluck().get(questId)).toBeNull();
  expect(await rpc("ask.list", { questId })).toMatchObject([{ options: [{ label: "Confirm" }, { label: "Keep current setting" }] }]);
  await rpc("quest.close", { questId, summary: "Stop here", notDone: "Nothing", doneWhen: [] });
  expect(state()).toBe("closed");
  expect(await rpc("ask.list", { questId })).toEqual([]);
}));

it("auto-closes only after a user confirms the condition and records why", () => fixture(async ({ db, questId, call, rpc, state, sweep }) => {
  await call("plan", { basedOn: 0, section: "doneWhen", id: "ship", text: "Ship it" });
  await call("work", { action: "plan", items: [{ id: "W1", title: "Ship", track: "A" }] });
  await call("work", { action: "back", id: "ship", value: "W1" });
  await sweep();
  expect(state()).toBe("open");
  await call("work", { action: "auto-close", value: "all-done-when" });
  const [ask] = await rpc("ask.list", { questId }) as { id: string; version: number }[];
  await sweep();
  expect(state()).toBe("open");
  await rpc("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option: 1 } });
  await sweep();
  expect(state()).toBe("open");
  applyWorkFact(db, questId, "W1", "merged", Date.now(), 5_000);
  await sweep();
  expect(state()).toBe("closed");
  expect(db.prepare("SELECT json_extract(detail,'$.reason') FROM history WHERE kind = 'quest-closed'").pluck().get()).toBe("all-done-when");
  expect(await rpc("ask.list", { questId })).toEqual([]);
}));

it("accepts only the named condition at user start", () => fixture(async ({ db, harness, rpc }) => {
  const thread = makeThreadResponse({ id: "thr_adopt", providerId: "pi", status: "idle" });
  harness.sdk.stub("threads.get", async () => thread);
  await expect(rpc("quest.start", { goal: "Configured quest", threadId: thread.id, autoClose: "test -f ready" })).rejects.toThrow();
  const result = await harness.behavior.runCli(["start", "Configured quest", "--thread", thread.id, "--auto-close", "all-done-when", "--json"]);
  expect(result.exitCode).toBe(0);
  const { quest } = JSON.parse(result.stdout);
  expect(db.prepare("SELECT auto_close FROM quests WHERE quest_id = ?").pluck().get(quest.questId)).toBe("all-done-when");
}));

it("reads Keeper and worker progress directly from their current journals", () => fixture(async ({ db, questId, keeper, harness, call }) => {
  const worker = "thr_smith";
  db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES (?, ?, 'smith', 'Birch', 'test', 'active')").run(worker, questId);
  const journal = (threadId: string, action: object) => harness.behavior.callAgentTool("journal", action, { threadId });
  const { id: step } = JSON.parse(String(await journal(keeper.id, { action: "add", text: "Ship the change" })));
  const { id: maker } = JSON.parse(String(await journal(worker, { action: "add", text: "Build the change" })));
  await call("work", { action: "plan", items: [{ id: "W1", title: "Ship", track: "A", step, owner: worker }] });
  const page = async () => JSON.parse(String(await call("ledger", { section: "progress" }))).items;
  expect(await page()).toMatchObject([
    { kind: "keeper-step", id: step, status: "todo", work: [{ id: "W1", state: "planned" }] },
    { kind: "worker-progress", name: "Birch", total: 1, done: 0, current: { id: maker } },
  ]);
  await journal(worker, { action: "start", id: maker });
  expect(await page()).toMatchObject([{ kind: "keeper-step" }, { kind: "worker-progress", doing: 1, current: { state: "doing" } }]);
}));

it("does not honor an ask after its supporting fact stops qualifying", () => fixture(async ({ db, questId, call, rpc, state, sweep }) => {
  await call("plan", { basedOn: 0, section: "doneWhen", id: "ship", text: "Ship it" });
  await call("work", { action: "plan", items: [{ id: "W1", title: "Ship", track: "A" }] });
  applyWorkFact(db, questId, "W1", "merged", Date.now(), null);
  await call("close", { summary: "Done", notDone: "Nothing", doneWhen: [{ id: "ship", evidence: "W1" }] });
  const [ask] = await rpc("ask.list", { questId }) as { id: string; version: number }[];
  applyWorkFact(db, questId, "W1", "reverted", Date.now(), null);
  await rpc("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option: 1 } });
  await sweep();
  expect(state()).toBe("open");
  expect(db.prepare("SELECT kind FROM history WHERE kind = 'ask-effect-superseded'").pluck().get()).toBe("ask-effect-superseded");
}));
