// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { registerTools } from "../../src/server/tools";
import { setup } from "./runtime-fixture";
import { planInput, seedLegacyQuest, seedQuest } from "./support";

const databases: ReturnType<typeof setup>["k"]["store"]["db"][] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

async function fixture(questId?: string) {
  const f = setup();
  databases.push(f.k.store.db);
  registerTools(f.bb, f.runtime);
  const id = f.k.store.id;
  const override = questId && vi.spyOn(f.k.store, "id").mockImplementation(prefix => prefix === "quest" ? questId : id(prefix));
  const quest = await seedQuest(f.k, "lead", "Check the release", "Release check");
  if (override) override.mockRestore();
  const boardQuestId = quest.id;
  const w1 = { ...planInput(boardQuestId).waypoints[0]!, check: "keeper" as const };
  const w2 = { ...w1, id: "w2", title: "Record the result" };
  const slot = { classId: "smith", characterId: null, model: null, purpose: "Build", waypointIds: ["w1"] };
  const base = { ...planInput(boardQuestId), waypoints: [w1, w2], party: [slot] };
  const call = (name: string, input: object, threadId = "lead") =>
    f.harness.behavior.invokeAgentTool(name, input, { threadId }) as Promise<string>;
  const whole = (input: object = base) => call("tavern_plan", input);
  const patch = (changes: object[], basedOn = 1, threadId = "lead") =>
    call("tavern_plan", { boardQuestId, basedOn, changeNote: "Revise the map", changes }, threadId);
  const read = (input = {}, threadId = "lead") => call("tavern_status", { section: "plan", boardQuestId, ...input }, threadId);
  const saved = (version: number) => f.k.store.get("plans", `${boardQuestId}:${version}`);
  const greenlight = () => f.k.store.openAsks("lead", boardQuestId).find(ask => ask.kind === "greenlight");
  const approve = () => f.runtime.answerAsk(greenlight()!.id, "approve", null, "page", true);
  const bind = (threadId: string, questId = boardQuestId) => f.k.bind(threadId, "smith", "bram", "project", {
    keeperThreadId: "lead", boardQuestId: questId, waypointId: null, errand: false, title: "Build",
    brief: { outcome: "Build", mode: "make-it-work", outOfScope: "Deploying", doneWhen: "Checks pass", context: [], questions: [], timeboxMinutes: null },
  });
  return { ...f, boardQuestId, base, w1, w2, slot, call, whole, patch, read, saved, greenlight, approve, bind };
}

it("pages the exact pretty JSON and pins the version in the continuation", async () => {
  const f = await fixture();
  await f.whole({ ...f.base, findings: ["🧪".repeat(6800), "🧪".repeat(6800), "b".repeat(13_600)] });
  const original = JSON.stringify(f.saved(1), null, 2);
  expect(original.length).toBeGreaterThan(40_000);
  let offset = 0;
  let assembled = "";
  while (offset < original.length) {
    const page = await f.read(offset ? { version: 1, offset } : {});
    const match = page.match(/^Saved plan v1, characters (\d+)-(\d+) of (\d+) \(data\):\n([\s\S]*)\n(More: .*|End of plan\.)$/)!;
    expect(Number(match[1])).toBe(offset);
    const end = Number(match[2]);
    expect(end).toBeGreaterThan(offset);
    expect(Number(match[3])).toBe(original.length);
    expect(match[4]!.length).toBe(end - offset);
    expect(match[4]).not.toMatch(/[\uD800-\uDBFF]$/);
    expect(page.length).toBeLessThanOrEqual(f.runtime.config().limits.transport.toolResultChars);
    expect(match[5]).toBe(end === original.length ? "End of plan." :
      `More: call tavern_status section=plan boardQuestId=${f.boardQuestId} version=1 offset=${end}.`);
    assembled += match[4];
    if (!offset) {
      expect(end).toBeGreaterThan(8_000);
      await f.whole({ ...f.base, goal: "New current version" });
    }
    offset = end;
  }
  expect(assembled).toBe(original);
  expect(await f.read()).toContain('"goal": "New current version"');
  await expect(f.read({ version: 99 })).rejects.toThrow(/no saved plan v99/i);
});

it("keeps continuation instructions intact with a 120-character quest ID at the 512-character result limit", async () => {
  const questId = `quest_${"a".repeat(114)}`;
  const f = await fixture(questId);
  expect(f.boardQuestId).toBe(questId);
  await f.whole({ ...f.base, goal: "A long plan. ".repeat(100) });
  const config = f.runtime.config();
  const toolResultChars = 512;
  vi.spyOn(f.runtime, "config").mockReturnValue({ ...config, limits: {
    ...config.limits, transport: { ...config.limits.transport, toolResultChars },
  } });
  const page = await f.read();
  const end = Number(page.match(/characters 0-(\d+)/)?.[1]);
  expect(end).toBeGreaterThan(0);
  expect(page.length).toBeLessThanOrEqual(toolResultChars);
  expect(page).toContain(`boardQuestId=${questId} version=1 offset=${end}.`);
  expect(await f.read({ version: 1, offset: end })).toContain(`characters ${end}-`);
});

it("allows the Keeper and members of the quest, not other Keepers or other quests' members", async () => {
  const f = await fixture();
  await f.whole();
  f.bind("maker");
  f.k.bind("other", "keeper", "moss", "project");
  const elsewhere = seedLegacyQuest(f.k, "lead", "Another goal", "Another");
  f.bind("elsewhere", elsewhere.id);
  expect(await f.read({}, "maker")).toBe(await f.read());
  for (const caller of ["other", "elsewhere"]) await expect(f.read({}, caller)).rejects.toThrow(/only.*Keeper.*member/i);
  for (const caller of ["other", "maker"]) await expect(f.patch([{ op: "set-plan", fields: { goal: "Denied" } }], 1, caller)).rejects.toThrow(/Keeper/i);
  expect(f.saved(2)).toBeNull();
});

it("changes the owner by waypoint id without replacing the approved staffing", async () => {
  const f = await fixture();
  expect(await f.whole()).toContain("Plan v1 saved. Await the user's explicit greenlight");
  await f.approve();
  f.bind("maker");
  const old = f.saved(1)!;
  expect(await f.patch([{ op: "set-waypoint", id: "w1", fields: { owner: "maker" } }]))
    .toContain("Staffing remains within approved plan v1");
  expect(f.saved(2)).toEqual({ ...old, version: 2, changeNote: "Revise the map", waypoints: [{ ...old.waypoints[0], owner: "maker" }, old.waypoints[1]] });
  expect(f.saved(1)).toEqual(old);
  expect(f.greenlight()).toBeUndefined();
});

it("applies ordered waypoint, party and plan field edits", async () => {
  const f = await fixture();
  await f.whole({ ...f.base, waypoints: [...f.base.waypoints, { ...f.w2, id: "w3", title: "Keep third" }] });
  const w4 = { ...f.w1, id: "w4", title: "Draft the result", dependsOn: ["w1"] };
  const fields = { goal: "Confirm the release", doneWhen: "The result is logged", findings: ["A report exists"],
    assumptions: ["The report is current"], questions: [{ id: "q1", text: "Use the report?", options: ["Yes"], recommended: 0, reversible: true }],
    reviewLoad: "Two reviews", eta: "After the checks" };
  const slot = { ...f.slot, waypointIds: ["w4"] };
  await f.patch([
    { op: "add-waypoint", after: "w1", waypoint: w4 },
    { op: "remove-waypoint", id: "w2" },
    { op: "set-party", index: 1, entry: slot },
    { op: "remove-party", index: 0 },
    { op: "set-party", index: 0, entry: { ...slot, purpose: "Draft" } },
    { op: "set-plan", fields },
  ]);
  expect(f.saved(2)).toMatchObject({ ...fields, waypoints: [f.w1, w4, { id: "w3" }], party: [{ ...slot, purpose: "Draft" }] });
});

it("refuses a stale base and names the current version", async () => {
  const f = await fixture();
  await f.whole();
  await f.whole();
  await expect(f.patch([{ op: "set-plan", fields: { goal: "Stale edit" } }])).rejects.toThrow(/current version is v2/i);
  expect(f.saved(3)).toBeNull();
});

it("does not accept a patch mixed with whole-plan fields or a stale guard without changes", async () => {
  const f = await fixture();
  await f.whole();
  await expect(f.whole({ ...f.base, basedOn: 1, changes: [{ op: "remove-waypoint", id: "w2" }] }))
    .rejects.toThrow(/unrecognized keys/i);
  await expect(f.whole({ ...f.base, basedOn: 1 })).rejects.toThrow(/changes.*array/i);
  expect(f.saved(2)).toBeNull();
});

it("does not overwrite a version saved while a patch awaits journal preparation", async () => {
  const f = await fixture();
  await f.whole();
  f.bind("maker");
  let enter!: () => void;
  let resume!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const resumed = new Promise<void>(resolve => { resume = resolve; });
  vi.spyOn(f.port, "prepare").mockImplementationOnce(() => {
    enter();
    return resumed;
  });
  const edit = f.patch([{ op: "set-waypoint", id: "w1", fields: { owner: "maker" } }]);
  const error = edit.catch((failure: unknown) => failure);
  try {
    await Promise.race([entered, edit.then(() => { throw new Error("Patch did not prepare the journal"); })]);
    await f.whole({ ...f.base, goal: "The newer goal" });
  } finally {
    resume();
  }
  expect(await error).toMatchObject({ message: expect.stringMatching(/current version is v2/i) });
  expect(f.saved(2)?.goal).toBe("The newer goal");
  expect(f.saved(3)).toBeNull();
});

it.each([
  [{ op: "set-waypoint", id: "w9", fields: { title: "Unknown" } }, /unknown waypoint.*w9/i],
  [{ op: "add-waypoint", after: "w9", waypoint: { ...planInput("fixture").waypoints[0], id: "w3", check: "keeper" } }, /unknown waypoint.*w9/i],
  [{ op: "remove-waypoint", id: "w1" }, /valid dependencies/i],
  [{ op: "set-waypoint", id: "w2", fields: { actor: "user" } }, /use.*you for the user/i],
  [{ op: "set-party", index: 3, entry: { classId: "smith", characterId: null, model: null, purpose: "Build", waypointIds: ["w2"] } }, /party.*3/i],
])("refuses invalid changes without saving a version or reopening approval: %j", async (change, message) => {
  const f = await fixture();
  await f.whole({ ...f.base, party: [], waypoints: [f.w1, { ...f.w2, dependsOn: ["w1"] }] });
  const originalAsk = f.greenlight()!.id;
  await expect(f.patch([{ op: "set-plan", fields: { goal: "Do not save this" } }, change])).rejects.toThrow(message);
  expect(f.k.quest(f.boardQuestId).planVersion).toBe(1);
  expect(f.saved(2)).toBeNull();
  expect(f.greenlight()!.id).toBe(originalAsk);
});

it.each(["patch", "whole"])("requests the same explicit greenlight when %s adds staffing", async mode => {
  const f = await fixture();
  await f.whole();
  await f.approve();
  const slot = { ...f.slot, classId: "warden", waypointIds: ["w2"] };
  const result = mode === "patch" ? await f.patch([{ op: "set-party", index: 1, entry: slot }]) :
    await f.whole({ ...f.base, party: [...f.base.party, slot] });
  expect(result).toContain("Plan v2 saved. Await the user's explicit greenlight for this plan.");
  expect(f.k.quest(f.boardQuestId)).toMatchObject({ phase: "greenlight", greenlitVersion: 1, planVersion: 2 });
  expect(f.greenlight()?.effect).toMatchObject({ type: "greenlight", planVersion: 2 });
});

it.each(["patch", "whole"])("requests a new greenlight when %s weakens a greenlit check", async mode => {
  const f = await fixture();
  await f.whole({ ...f.base, waypoints: [{ ...f.w1, check: "warden" }, f.w2] });
  await f.approve();
  const weak = { ...f.w1, check: "none" };
  const result = mode === "patch" ? await f.patch([{ op: "set-waypoint", id: "w1", fields: { check: "none" } }])
    : await f.whole({ ...f.base, changeNote: "Revise the map", waypoints: [weak, f.w2] });
  expect(result).toContain("Plan v2 saved. Await the user's explicit greenlight for this plan.");
  expect(f.k.quest(f.boardQuestId).phase).toBe("greenlight");
  expect(f.greenlight()?.effect).toMatchObject({ type: "greenlight", planVersion: 2 });
});

it("stores the same plan as a whole submission of the same JSON", async () => {
  const a = await fixture();
  await a.whole({ ...a.base, reversible: true, alwaysAskKinds: ["production"] });
  await a.approve();
  const r1 = await a.patch([{ op: "set-waypoint", id: "w2", fields: { title: "Renamed", dependsOn: ["w1"] } },
    { op: "set-party", index: 1, entry: { ...a.slot, classId: "warden", waypointIds: ["w2"] } }]);
  const b = await fixture();
  await b.whole({ ...b.base, reversible: true, alwaysAskKinds: ["production"] });
  await b.approve();
  const r2 = await b.whole({ ...b.base, reversible: true, alwaysAskKinds: ["production"], changeNote: "Revise the map",
    waypoints: [b.w1, { ...b.w2, title: "Renamed", dependsOn: ["w1"] }], party: [b.slot, { ...b.slot, classId: "warden", waypointIds: ["w2"] }] });
  expect(a.saved(2)).toEqual({ ...b.saved(2), boardQuestId: a.boardQuestId, createdAt: a.saved(2)?.createdAt });
  expect(r1.replaceAll(a.boardQuestId, "Q")).toBe(r2.replaceAll(b.boardQuestId, "Q"));
  expect(a.k.quest(a.boardQuestId).phase).toBe(b.k.quest(b.boardQuestId).phase);
});

it("refuses duplicate ids, an empty plan and cycles without saving a revision", async () => {
  const f = await fixture();
  await f.whole();
  await expect(f.patch([{ op: "add-waypoint", after: "w2", waypoint: f.w1 }])).rejects.toThrow(/unique ids/i);
  await expect(f.patch([{ op: "remove-waypoint", id: "w2" }, { op: "remove-waypoint", id: "w1" }])).rejects.toThrow(/too small/i);
  await expect(f.patch([{ op: "set-waypoint", id: "w1", fields: { dependsOn: ["w2"] } },
    { op: "set-waypoint", id: "w2", fields: { dependsOn: ["w1"] } }])).rejects.toThrow(/cycle/i);
  expect(f.saved(2)).toBeNull();
  expect(f.k.quest(f.boardQuestId).planVersion).toBe(1);
});

it("refuses reversible, alwaysAskKinds, spendBudgetCents and fromSteer in a revision", async () => {
  const f = await fixture();
  await f.whole();
  for (const fields of [{ reversible: true }, { alwaysAskKinds: [] }, { spendBudgetCents: 100 }])
    await expect(f.patch([{ op: "set-plan", fields }])).rejects.toThrow(/unrecognized/i);
  await expect(f.call("tavern_plan", { boardQuestId: f.boardQuestId, basedOn: 1, changeNote: null, fromSteer: "r1",
    changes: [{ op: "remove-waypoint", id: "w2" }] })).rejects.toThrow(/unrecognized/i);
  expect(f.saved(2)).toBeNull();
});
