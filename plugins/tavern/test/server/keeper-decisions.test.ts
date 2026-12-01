// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { registerTools } from "../../src/server/tools";
import { registerRpc } from "../../src/server/rpc";
import { Keeper } from "../../src/server/keeper/service";
import { TavernRuntime } from "../../src/server/runtime";
import { registerJournal } from "../../src/server/journal";
import { withMemberFixtures } from "./member-fixture";
import { setup } from "./runtime-fixture";
import { planInput, putQuestFixture, seedLegacyQuest, seedQuest, waypointEntry } from "./support";

const databases: ReturnType<typeof setup>["k"]["store"]["db"][] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
const checkedPlan = (id: string) => {
  const plan = planInput(id);
  return { ...plan, waypoints: [{ ...plan.waypoints[0]!, owner: "maker", check: "warden" as const }],
    party: [{ classId: "warden", characterId: "vex", model: null, purpose: "Check", waypointIds: ["w1"] }] };
};

async function fixture() {
  const f = setup(); databases.push(f.k.store.db);
  const registered = vi.spyOn(f.bb.agents, "registerTool");
  registerTools(f.bb, f.runtime);
  const q = await seedQuest(f.k, "lead", "Check the parser", "Parser");
  const plan = checkedPlan(q.id);
  f.k.plan("lead", plan);
  const greenlight = f.k.store.openAsks("lead", q.id).find(a => a.kind === "greenlight")!;
  f.k.answerAsk(greenlight.id, "approve", null, "page", "user");
  const fields = { boardQuestId: q.id, text: "Run the staging check", why: "It proves the output", reversible: true, source: "keeper",
    coveredBy: { kind: "plan" as const, version: 1, waypointId: "w1" }, options: ["Run staging", "Keep local only"],
    consequence: { change: "Staging receives the test build", audience: "The test party", undo: "Remove the test build" }, unsure: false };
  const decide = (override: Record<string, unknown> = {}) => f.harness.behavior.invokeAgentTool("tavern_decide",
    Object.fromEntries(Object.entries({ ...fields, ...override }).filter(([, value]) => value !== undefined)), { threadId: "lead" });
  return { ...f, q, plan, fields, decide, registered };
}

it("saves the Keeper's structured check instead of discarding it at the tool boundary", async () => {
  const f = await fixture();
  await f.decide();
  const { coveredBy, options, consequence, unsure } = f.fields;
  expect(f.k.store.all("decisions")).toEqual([expect.objectContaining({ coveredBy, options, consequence, unsure })]);
});

it.each([
  [{ kind: "route", id: "nonexistent" }, /Route nonexistent.*not recorded for this Keeper/i],
  [{ kind: "rule", id: "nonexistent" }, /Rule nonexistent.*not active here/i],
  [{ kind: "answer", id: "nonexistent" }, /Ask nonexistent.*not a user answer for this decision/i],
  [{ kind: "plan", version: 1, waypointId: "missing-waypoint" }, /Plan v1.*no waypoint missing-waypoint/i],
])("refuses a false coverage citation: %j", async (coveredBy, message) => {
  const f = await fixture();
  await expect(f.decide({ coveredBy })).rejects.toThrow(message);
  expect(f.k.store.all("decisions")).toHaveLength(0);
});

it("uses the opening route before greenlight, but not as proof for another quest", async () => {
  const f = await fixture();
  const thin = seedLegacyQuest(f.k, "lead", "Scout another parser", "Scout");
  const opening = f.k.store.query("routes", "keeperThreadId", "lead", 50).find(route => route.boardQuestId === thin.id)!;
  await expect(f.decide({ boardQuestId: thin.id, coveredBy: { kind: "route", id: opening.id } })).resolves.toContain("Run the staging check");
  await expect(f.decide({ coveredBy: { kind: "route", id: opening.id } })).rejects.toThrow(/Route .*does not name quest/i);
});

it("refuses uncertainty without answering or recording a decision", async () => {
  const f = await fixture();
  await expect(f.decide({ unsure: true })).rejects.toThrow(/ask the user/i);
  expect(f.k.store.all("decisions")).toHaveLength(0);
});

it("publishes flattened decision fields and still requires exact coverage and consequences", async () => {
  const f = await fixture();
  const tool = f.registered.mock.calls.find(([tool]) => tool.name === "tavern_decide")![0];
  const schema = tool.parameters as { type?: string; properties?: Record<string, unknown>; required?: string[] };
  expect(schema.type).toBe("object");
  for (const field of ["text", "coverageKind", "coverageId", "planVersion", "waypointId", "change", "audience", "undo", "options", "askId", "optionId"])
    expect(schema.properties).toHaveProperty(field);
  expect(schema.required).toContain("unsure");
  await expect(f.decide({ coveredBy: undefined })).rejects.toThrow(/coverageKind/);
  await expect(f.decide({ coveredBy: undefined, coverageKind: "plan", planVersion: 1 })).rejects.toThrow(/waypointId/);
  await expect(f.decide({ consequence: undefined, change: "Staging", audience: "Test party" })).rejects.toThrow(/undo/);
});

it("uses flat coverage and consequence fields without claiming a user answer", async () => {
  const f = await fixture();
  await f.decide({ coveredBy: undefined, consequence: undefined, source: undefined, coverageKind: "plan", planVersion: 1, waypointId: "w1", ...f.fields.consequence });
  expect(f.k.store.all("decisions")).toMatchObject([{ coveredBy: f.fields.coveredBy, consequence: f.fields.consequence, source: "keeper" }]);
});

const flatPlan = { coveredBy: undefined, coverageKind: "plan", planVersion: 1, waypointId: "w1" };

async function steer(f: Awaited<ReturnType<typeof fixture>>, boardQuestIds = [f.q.id], accepted = true, rowId = "steer-row") {
  f.k.receiveUser("lead", "Keep the check local", null, rowId, f.time(), accepted);
  const result = await f.harness.behavior.invokeAgentTool("tavern_route", {
    kind: "steer", boardQuestIds, summary: "Keep the check local", notes: [],
  }, { threadId: "lead" });
  return JSON.parse(result as string).id as string;
}

it("binds flat plan coverage to the sole open quest only when boardQuestId is omitted", async () => {
  const f = await fixture();
  await f.decide({ ...flatPlan, boardQuestId: undefined });
  await expect(f.decide({ ...flatPlan, boardQuestId: null })).rejects.toThrow(/Plan coverage.*pass boardQuestId/i);
  expect(f.k.store.all("decisions")).toMatchObject([{ boardQuestId: f.q.id, coveredBy: f.fields.coveredBy }]);
});

it("requires boardQuestId when plan or route coverage does not identify a single quest", async () => {
  const f = await fixture();
  const other = seedLegacyQuest(f.k, "lead", "Scout elsewhere", "Scout");
  const routeId = await steer(f, [f.q.id, other.id]);
  await expect(f.decide({ ...flatPlan, boardQuestId: undefined })).rejects.toThrow(/Plan coverage.*pass boardQuestId/i);
  const flatRoute = { coveredBy: undefined, coverageKind: "route", coverageId: routeId };
  await expect(f.decide({ ...flatRoute, boardQuestId: undefined })).rejects.toThrow(/Route .*names multiple quests.*pass boardQuestId/i);
  expect(f.k.store.all("decisions")).toHaveLength(0);
  await f.decide(flatRoute);
  expect(f.k.store.all("decisions")).toMatchObject([{ boardQuestId: f.q.id }]);
});

it("does not infer a quest from a paginated list that hides a second open quest", async () => {
  const f = await fixture();
  seedLegacyQuest(f.k, "lead", "Scout elsewhere", "Scout");
  for (let i = 0; i < 99; i++) {
    const id = `returned-quest-${i}`;
    putQuestFixture(f.k.store, id, { ...f.q, id, phase: "done", endedAt: f.time() });
  }
  await expect(f.decide({ ...flatPlan, boardQuestId: undefined })).rejects.toThrow(/Plan coverage.*pass boardQuestId/i);
  expect(f.k.store.all("decisions")).toHaveLength(0);
});

it("preserves flat plan coverage with source steer and records the exact source route separately", async () => {
  const f = await fixture();
  const sourceRef = await steer(f);
  await f.decide({ ...flatPlan, source: "steer", sourceRef });
  await expect(f.decide({ ...flatPlan, source: "steer" })).rejects.toThrow(/sourceRef.*steer/i);
  expect(f.k.store.all("decisions")).toMatchObject([{ boardQuestId: f.q.id, source: "steer", sourceRef, coveredBy: f.fields.coveredBy }]);
});

it("takes the quest and steer source from a single accepted route without asking for the ID twice", async () => {
  const f = await fixture();
  seedLegacyQuest(f.k, "lead", "Scout elsewhere", "Scout");
  const routeId = await steer(f);
  await f.decide({ boardQuestId: undefined, coveredBy: undefined, coverageKind: "route", coverageId: routeId, source: "steer" });
  expect(f.k.store.all("decisions")).toMatchObject([{ boardQuestId: f.q.id, source: "steer", sourceRef: routeId, coveredBy: { kind: "route", id: routeId } }]);
});

it("accepts an aside only outside a quest, even if a legacy aside names one", async () => {
  const f = await fixture();
  f.k.receiveUser("lead", "Keep this note handy");
  const aside = f.k.route("lead", { kind: "aside", summary: "A note", notes: [] });
  const coverage = { coveredBy: undefined, coverageKind: "route", coverageId: aside.id };
  await f.decide({ ...coverage, boardQuestId: undefined });
  f.k.store.put("routes", aside.id, { ...aside, boardQuestId: f.q.id });
  await expect(f.decide(coverage)).rejects.toThrow(/aside.*only.*outside a quest/i);
  expect(f.k.store.all("decisions")).toMatchObject([{ boardQuestId: null }]);
});

it("will not record route coverage or attribute a plan-covered decision to a queued or cancelled steer", async () => {
  const f = await fixture();
  const routeId = await steer(f, [f.q.id], false);
  const routeCoverage = { coveredBy: undefined, coverageKind: "route", coverageId: routeId };
  const steerSource = { ...flatPlan, source: "steer", sourceRef: routeId };
  await expect(f.decide(routeCoverage)).rejects.toThrow(/Route .*no accepted user message/i);
  await expect(f.decide(steerSource)).rejects.toThrow(/Route .*no accepted user message/i);
  f.k.receiveUser("lead", "Keep the check local", null, "steer-row", f.time(), true);
  await f.decide(routeCoverage);
  const cancelledId = await steer(f, [f.q.id], false, "cancelled-row");
  f.k.cancelUser("lead", "cancelled-row");
  await expect(f.decide({ ...routeCoverage, coverageId: cancelledId })).rejects.toThrow(/cancelled.*route/i);
  await expect(f.decide({ ...steerSource, sourceRef: cancelledId })).rejects.toThrow(/cancelled.*route/i);
  expect(f.k.store.all("decisions")).toHaveLength(1);
});

it("accepts the greenlit version for an unchanged waypoint, not one changed in a revision or still awaiting approval", async () => {
  const f = await fixture();
  for (const changeNote of ["Clarify the parser", "Add test notes"]) f.k.plan("lead", { ...f.plan, changeNote });
  const w13 = { ...f.plan.waypoints[0]!, id: "w13" };
  const addedReview = { ...f.plan, changeNote: "Add another check", waypoints: [...f.plan.waypoints, w13],
    party: [...f.plan.party, { ...f.plan.party[0]!, characterId: null, waypointIds: [w13.id] }] };
  f.k.plan("lead", addedReview);
  f.k.answerAsk(f.k.store.openAsks("lead", f.q.id).find(a => a.kind === "greenlight")!.id, "approve", null, "page", "user");
  f.k.plan("lead", { ...addedReview, changeNote: "Clarify the first check", waypoints: [{ ...addedReview.waypoints[0]!, title: "Check parser edge cases" }, w13] });
  expect(f.k.quest(f.q.id)).toMatchObject({ greenlitVersion: 4, checkPlanVersion: 5 });
  await f.decide({ ...flatPlan, planVersion: 4, waypointId: "w13" });
  await expect(f.decide({ ...flatPlan, planVersion: 4 })).rejects.toThrow(/waypoint w1.*changed.*planVersion 5/i);
  f.k.plan("lead", { ...addedReview, changeNote: "Drop the second Warden check", waypoints: [addedReview.waypoints[0]!, { ...w13, check: "keeper" }] });
  expect(f.k.quest(f.q.id)).toMatchObject({ phase: "greenlight", planVersion: 6, checkPlanVersion: 5 });
  await expect(f.decide({ ...flatPlan, planVersion: 6, waypointId: "w13" })).rejects.toThrow(/Plan v6.*not in effect.*planVersion 5/i);
  expect(f.k.store.all("decisions").filter(d => d.text === f.fields.text)).toMatchObject([{ coveredBy: { kind: "plan", version: 4, waypointId: "w13" } }]);
});

it("accepts the old decision and coverage field names, without treating prose as a receipt", async () => {
  const f = await fixture();
  const opening = f.k.store.query("routes", "keeperThreadId", "lead", 50).find(route => route.boardQuestId === f.q.id)!;
  await expect(f.decide({ text: undefined, decision: f.fields.text, coveredBy: { kind: "plan", ref: "plan v1" } })).rejects.toThrow(/planVersion.*waypointId/);
  await f.decide({ text: undefined, decision: f.fields.text, coveredBy: { kind: "route", routeId: opening.id } });
  expect(f.k.store.all("decisions")).toMatchObject([{ text: f.fields.text, coveredBy: { kind: "route", id: opening.id } }]);
});

it("derives the citation and alternatives from its exact delegated ask", async () => {
  const f = await fixture();
  f.k.authority.delegate(f.q.id, "credential", { act: "delegateQuest", surface: "page (client, unattested)", attribution: "user" });
  const options = [{ id: "use-local", label: "Use local access", detail: "It is available", recommended: true },
    { id: "wait", label: "Wait", detail: "No change", recommended: false }];
  const ask = f.k.ask("lead", { boardQuestId: f.q.id, kind: "credential", question: "How should we proceed?", why: "Access is needed", holds: [], meanwhile: "Inspect local setup", options, effect: { type: "decision" } });
  const overrides = { askId: ask.id, optionId: "use-local", coveredBy: undefined, options: undefined };
  await expect(f.decide({ ...overrides, unsure: true })).rejects.toThrow(/ask the user/i);
  await f.decide(overrides);
  expect(f.k.store.get("asks", ask.id)?.answer).toMatchObject({ by: "keeper", optionId: "use-local" });
  expect(f.k.store.all("decisions")).toEqual([expect.objectContaining({
    coveredBy: { kind: "answer", id: ask.id }, options: options.map(option => option.label), consequence: f.fields.consequence, unsure: false,
  })]);
});

it("records a widget answer by its exact quest ask and selected option without answering again", async () => {
  const f = await fixture();
  registerRpc(f.bb, f.runtime);
  const ask = f.k.ask("lead", { boardQuestId: f.q.id, kind: "decision", question: "Which check?", why: "Choose a check",
    holds: [], meanwhile: "Inspect the setup", options: [
      { id: "local", label: "Local", detail: "Run locally", recommended: true },
      { id: "staging", label: "Staging", detail: "Run in staging", recommended: false },
    ], effect: { type: "decision" } });
  await f.harness.invokeRpc("answerAsk", { askId: ask.id, via: "banner", optionId: "local", note: null });
  const answer = f.k.store.get("asks", ask.id)!;
  expect(answer).toMatchObject({ state: "answered", answer: { by: "user", optionId: "local" } });

  const exact = { source: "ask", askId: ask.id, optionId: "local", coveredBy: undefined, options: undefined };
  await expect(f.decide({ ...exact, optionId: "staging" })).rejects.toThrow(new RegExp(`${ask.id}.*local`));
  const wrong = seedLegacyQuest(f.k, "lead", "Unrelated work", "Other");
  await expect(f.decide({ ...exact, boardQuestId: wrong.id })).rejects.toThrow(new RegExp(`${ask.id}.*${f.q.id}`));
  await expect(f.decide({ source: "user", coveredBy: { kind: "answer", id: ask.id } })).rejects.toThrow(/cannot assert user consent/);
  await f.decide(exact);
  expect(f.k.store.all("decisions")).toEqual([expect.objectContaining({
    source: "ask", sourceRef: ask.id, askId: ask.id, optionId: "local", coveredBy: { kind: "answer", id: ask.id }, options: ["Local", "Staging"],
  })]);
  expect(f.k.store.get("asks", ask.id)).toEqual(answer);
  expect(f.k.store.events("lead", 0, 100).filter(e => e.type === "ask.answered" && e.data.askId === ask.id)).toHaveLength(1);
});

it.each([
  { authority: "user", requireUser: true, refusal: /belongs to the user/i },
  { authority: "keeper", requireUser: false, refusal: /The Warden verdict is no longer current/ },
] as const)("refuses an undelegated merge on the $authority lane without its required approval", async ({ authority, requireUser, refusal }) => {
  const f = await fixture();
  if (requireUser) {
    const settings = f.k.settings.bind(f.k);
    vi.spyOn(f.k, "settings").mockImplementation(id => {
      const current = settings(id);
      return { ...current, keepers: { ...current.keepers, alwaysAsk: [...current.keepers.alwaysAsk, "merge"] } };
    });
  }
  const ask = f.k.ask("lead", { boardQuestId: f.q.id, kind: "merge", question: "Merge it?", why: "Ready for merge", holds: [], meanwhile: "Nothing",
    options: [{ id: "approve", label: "Approve", detail: "Merge", recommended: true }], effect: { type: "decision" } });
  expect(f.k.authority.lane(ask)).toBe(authority);
  await expect(f.decide({ askId: ask.id, optionId: "approve", coveredBy: undefined, options: undefined })).rejects.toThrow(refusal);
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
  expect(f.k.store.all("decisions")).toHaveLength(0);
});

it("computes the version diff even when the Keeper repeats its reason", async () => {
  const f = await fixture();
  for (const [i, title] of ["Check parser output", "Check parser edge cases"].entries()) {
    f.k.plan("lead", { ...f.plan, changeNote: "Still within the party", waypoints: [{ ...f.plan.waypoints[0]!, title }] });
    const event = f.k.store.events("lead", 0, 100).filter(e => e.type === "plan.revised").at(-1);
    expect(event?.data).toMatchObject({ fromVersion: i + 1, toVersion: i + 2, reason: "Still within the party",
      diff: { waypoints: { changed: [{ id: "w1", fields: { title: { before: i ? "Check parser output" : "Build", after: title } } }] } } });
  }
  expect(f.k.quest(f.q.id)).toMatchObject({ phase: "build", planVersion: 3 });
  expect(f.k.store.openAsks("lead", f.q.id)).toHaveLength(0);
});

async function acceptedWaypoints() {
  const f = setup(); databases.push(f.k.store.db);
  const q = await seedQuest(f.k, "lead", "Build and accept", "Acceptance");
  f.k.store.put("quests", q.id, { ...q, waypointJournal: undefined });
  const base = planInput(q.id);
  const one = { ...base.waypoints[0]!, check: "keeper" as const };
  const two = { ...one, id: "w2", title: "Document" };
  const plan = { ...base, waypoints: [one, two] };
  f.k.plan("lead", plan);
  f.k.answerAsk(f.k.store.openAsks("lead", q.id).find(a => a.kind === "greenlight")!.id, "approve", null, "page", "user");
  f.port.linkedEntries = () => [waypointEntry("smith", q.id, "w1"), waypointEntry("smith", q.id, "w2", "a2")];
  const accept = (waypointId: string, reason: string) => f.k.settle("lead", { boardQuestId: q.id, waypointId, as: "accepted", reason });
  const original = accept("w1", "Tests cover the work");
  accept("w2", "Documentation checked");
  const waypoints = (version?: number) => f.k.summary(q.id, version).waypoints;
  return { ...f, q, plan, one, two, original, waypoints };
}

it("carries the original acceptance through unchanged versions and records it in history", async () => {
  const f = await acceptedWaypoints();
  for (const [i, goal] of ["First revision", "Next revision"].entries()) {
    f.k.plan("lead", { ...f.plan, goal, waypoints: [f.one, { ...f.two, doneWhen: "Include examples" }] });
    expect(f.waypoints()).toMatchObject([{ state: "accepted", resolutionReason: "Tests cover the work" }, { state: "reported" }]);
    expect(f.k.store.events("lead", 0, 100).filter(e => e.type === "waypoint.acceptance-carried").at(-1)?.data)
      .toEqual({ fromVersion: i + 1, toVersion: i + 2, acceptances: [{ waypointId: "w1", decisionId: f.original.id }] });
  }
  f.k.undoDecision(f.original.id);
  expect(f.waypoints().map(w => w.state)).toEqual(["reported", "reported"]);
});

it("does not revive acceptance after changing and restoring a waypoint definition", async () => {
  const f = await acceptedWaypoints();
  f.k.plan("lead", { ...f.plan, waypoints: [{ ...f.one, doneWhen: "Include the edge cases" }, f.two] });
  f.k.plan("lead", f.plan);
  expect(f.waypoints().map(w => w.state)).toEqual(["reported", "accepted"]);
  expect(f.waypoints(1).map(w => w.state)).toEqual(["accepted", "accepted"]);
});

it("reopening a carried acceptance prevents another carry", async () => {
  const f = await acceptedWaypoints();
  f.k.plan("lead", f.plan);
  f.k.settle("lead", { boardQuestId: f.q.id, waypointId: "w1", as: "open", reason: "Review again" });
  f.k.plan("lead", f.plan);
  expect(f.waypoints().map(w => w.state)).toEqual(["reported", "accepted"]);
});

it("Undo says a command that already ran cannot be reversed", async () => {
  const f = await fixture();
  const d = f.k.decide("lead", { ...f.fields, source: "keeper" }, undefined, { pullRequestGrant: { digest: "a".repeat(64) } });
  f.k.undoDecision(d.id);
  expect(f.k.store.events("lead", 0, 100).filter(e => e.type === "decision.undone").at(-1)?.text).toMatch(/already ran.*cannot be reversed/i);
});

async function reviewFixture() {
  const f = setup(); databases.push(f.k.store.db);
  f.bb.sdk.plugins.list = async () => ({ plugins: [] });
  f.bb.sdk.threads.getPluginMetadata = async () => ({});
  let k: Keeper, runtime: TavernRuntime;
  const journal = registerJournal(f.bb, f.k.store.db, {
    roleOf: id => runtime?.journalRole(id) ?? null,
    invalidate: () => {},
    verdictSubmitted: (actor, entries) => k.recordJournalVerdict(actor, entries),
  });
  k = withMemberFixtures(new Keeper(f.k.store, journal, f.time, () => {}));
  const q = await seedQuest(k, "lead", "Build and check", "Checked");
  const brief = { outcome: "Build", mode: "make-it-work" as const, outOfScope: "Publish", doneWhen: "Checks pass", context: [], questions: [], timeboxMinutes: null };
  k.bind("maker", "smith", "bram", "project", { keeperThreadId: "lead", boardQuestId: q.id, waypointId: "w1", title: "Build", errand: false, brief });
  k.bind("warden", "warden", "vex", "project", { keeperThreadId: "lead", boardQuestId: q.id, waypointId: "w1", title: "Check", errand: false, brief });
  k.bind("second-warden", "warden", null, "project", { keeperThreadId: "lead", boardQuestId: q.id, waypointId: "w1", title: "Second check", errand: false, brief });
  const first = checkedPlan(q.id);
  const plan = { ...first, party: [...first.party, { ...first.party[0]!, characterId: null }] };
  k.plan("lead", plan);
  k.answerAsk(k.store.openAsks("lead", q.id).find(a => a.kind === "greenlight")!.id, "approve", null, "page", "user");
  await journal.prepare("maker");
  const a = journal.linkWaypoint("maker", { boardQuestId: q.id, waypointId: "w1" }, "Check output", "maker", { kind: "tavern" });
  const ids = [a, "b2", "c3"];
  for (const id of ids.slice(1)) f.k.store.db.prepare("INSERT INTO questlog_entries(thread_id,id,board_quest_id,data) VALUES(?,?,?,?)")
    .run("maker", id, q.id, JSON.stringify(waypointEntry("maker", q.id, "w1", id)));
  const run = (threadId: string, input: unknown) => f.harness.behavior.invokeAgentTool("journal", input, { threadId });
  const evidence = [{ kind: "note" as const, ref: "Checked output", detail: "", exitCode: null }];
  const ready = async (selected = ids) => expect(await run("maker", { action: "done", ids: selected, evidence })).toEqual(expect.any(String));
  const report = (outcome: string) => k.report("maker", { status: "done", outcome, evidence, artifacts: [], confidence: null });
  const wardenCall = (warden: string, action: "verify" | "reject", selected: string[]) =>
    run(warden, { action, ids: selected, threadId: "maker", ...(action === "reject" ? { reason: "Does not meet the plan" } : {}), evidence });
  const verdict = async (...args: Parameters<typeof wardenCall>) => expect(await wardenCall(...args)).toEqual(expect.any(String));
  runtime = new TavernRuntime(f.bb, k, f.runtime.registry);
  registerTools(f.bb, runtime);
  const reportTool = (outcome: string) => f.harness.behavior.invokeAgentTool("tavern_report", { status: "done", outcome, evidence, artifacts: [] }, { threadId: "maker" });
  const send = vi.spyOn(f.bb.sdk.threads, "send");
  const tick = async () => { f.advance(180_000); await runtime.tick("lead"); };
  const rounds = () => k.store.events("lead", 0, 100).filter(event => event.type === "journal.reviewed");
  return { q, k, journal, plan, ids, ready, report, reportTool, verdict, wardenCall, rounds, tick, send };
}

it("records each Warden verdict when two Wardens verify three separate entries", async () => {
  const f = await reviewFixture();
  const [a, b, c] = f.ids as [string, string, string];
  await f.ready();
  await f.verdict("warden", "verify", [a]);
  await f.verdict("second-warden", "verify", [b]);
  await f.verdict("warden", "verify", [c]);
  expect(f.journal.get("maker").entries.filter(e => f.ids.includes(e.id)).map(e => e.status)).toEqual(["verified", "verified", "verified"]);
  expect(f.rounds().map(event => event.data.entryIds)).toEqual([[a], [b], [c]]);
  f.k.plan("lead", { ...f.plan, changeNote: "Keep the checked waypoint" });
  expect(f.k.summary(f.q.id).waypoints[0]?.state).toBe("verified");
  expect(f.k.store.events("lead", 0, 100).filter(e => e.type === "waypoint.acceptance-carried")).toEqual([]);
});

it("lets the Warden review another corrected report without forcing a new plan", async () => {
  const f = await reviewFixture();
  const [a, b, c] = f.ids as [string, string, string];
  await f.ready();
  const first = f.report("Ready for review");
  await f.verdict("warden", "verify", [c]);
  await f.verdict("warden", "reject", [a]);
  await f.verdict("second-warden", "reject", [b]);
  await f.ready([a, b]);
  const duplicate = f.report("Ready for review");
  expect(duplicate.id).toBe(first.id);
  await f.verdict("warden", "reject", [a, b]);
  const rejections = f.k.store.events("lead", 0, 100).filter(event => event.data.verdict === "rejected");
  expect(rejections.map(event => event.data.entryIds)).toEqual([[a], [b], [a, b]]);
  await f.ready([a, b]);
  f.k.store.patch("lead", { cursor: f.k.store.eventSequence("lead"), userAt: null, reanchor: null });
  f.k.endTurn("lead");
  const toolResult = await f.reportTool("Third attempt finished");
  expect(toolResult).toMatch(/^Report written.*\nReport id: [^\n]+$/);
  const third = f.k.store.all("reports").find(report => report.outcome === "Third attempt finished")!;
  expect(third).not.toHaveProperty("reviewWait");
  await f.tick();
  const sent = JSON.stringify(f.send.mock.calls);
  expect(sent).toContain("Third attempt finished");
  expect(sent).not.toMatch(/record a new plan version before the next review/i);
  await f.verdict("warden", "verify", [a, b]);
  expect(f.journal.get("maker").entries.filter(entry => [a, b].includes(entry.id)).map(entry => entry.status)).toEqual(["verified", "verified"]);
  expect(f.rounds().map(e => e.data.verdict)).toEqual(["verified", "rejected", "rejected", "rejected", "verified"]);
  expect(f.k.quest(f.q.id).planVersion).toBe(1);
});
