import { expect, it } from "vitest";
import { AGENT_BUDGET, assertByteCeiling } from "../../src/agents/budget.ts";
import { renderStanding, type Standing } from "../../src/core/live-standing.ts";
import { emptyPlan } from "../../src/core/plan.ts";

const act = { toolName: "bash", input: { command: "printf '%s\\n' 'hello' | example-send", timeout: 25 }, cwd: "/tmp/repo" };
const fixture = (text: string): Standing => ({
  questId: "qst_fixture", goal: text, ledger: "tavern_ledger", grant: "tavern_grant",
  plan: { ...emptyPlan(), changeCount: 4, notes: [{ id: "decision-db", text }],
    doneWhen: [{ id: "done", text }], deliverables: [{ id: "patch", text, state: "seen" }], rules: [{ id: "rule", text }] },
  wake: { id: "sample-wake", kind: "tick", nextAt: 60_000 },
  now: { id: "000002", text, status: "doing" }, next: { id: "000003", text, status: "todo" },
  open: Array.from({ length: 50 }, (_, i) => ({ id: "ask-" + i, version: 2, question: text })),
  answered: Array.from({ length: 4 }, (_, i) => ({ id: "answer-" + i, question: text, text })),
  held: [{ id: "ready", kind: "send", state: "approved", invocation: act },
    ...Array.from({ length: 19 }, (_, i) => ({ id: "held-" + i, kind: "send", state: "waiting" as const }))],
});

it.each([
  ["Keeper", AGENT_BUDGET.roles.questKeeper.standing],
  ["home Keeper", AGENT_BUDGET.roles.homeKeeper.standing],
  ["worker", AGENT_BUDGET.roles.smith.standing],
] as const)("keeps the maximum-load %s block within %i UTF-8 bytes", (name, ceiling) => {
  const data = fixture("🧭".repeat(700));
  if (name === "worker") data.worker = { brief: data.goal, keeper: "thr_fixture" };
  else data.status = { state: "Blocked", reason: "Step is blocked: " + data.goal };
  if (name === "home Keeper") data.home = {
    unpaused: 500, paused: 400,
    started: Array.from({ length: 50 }, (_, i) => ({
      questId: `qst_${i}`, name: data.goal, keeper: "Wren", threadId: "thr_started",
    })),
  };
  const text = renderStanding(data);
  expect(ceiling).toBe(name === "worker" ? 1_400 : 2_600);
  if (data.home) {
    expect(text).toContain("Open quests: 900 (500 unpaused, 400 paused)");
    expect(text).toContain("Keeper Wren (thr_started), started by the user");
    expect(text).toContain("More in the ledger");
  }
  expect(text).toMatch(/Now: \[000002\] doing: .*\nNext: \[000003\]/);
  expect(text).toContain("held-0");
  expect(text).toContain("\nNext wake: sample-wake (1970-01-01T00:01:00.000Z)\n");
  if (data.status) expect(text).toContain("Standing: Blocked: Step is blocked:");
  expect(text).not.toContain("�");
  expect(text).toContain("Read tavern_ledger for anything not shown here.");
  assertByteCeiling(name, Buffer.byteLength(text), ceiling);
  const oneOver = text + "x".repeat(ceiling - Buffer.byteLength(text) + 1);
  expect(() => assertByteCeiling(name, Buffer.byteLength(oneOver), ceiling)).toThrow(/is 1 byte over/);
});

it("shows current facts and replayable tool arguments without copying a fourth answer", () => {
  const data = fixture("Check receipts");
  data.open = data.open.slice(0, 3);
  data.held = data.held.slice(0, 2);
  const text = renderStanding(data);
  expect(text).toContain("plan v4");
  expect(text).toContain("decision-db: Check receipts");
  expect(text).toContain("patch (seen): Check receipts");
  expect(text).toContain("ask-2 v2: Check receipts");
  expect(text).toContain("answer-2");
  expect(text).not.toContain("answer-3");
  expect(text).toContain(JSON.stringify(act));
  const revised = renderStanding({ ...data, now: { ...data.now!, status: "blocked" }, open: data.open.slice(1),
    plan: { ...data.plan, notes: [{ id: "next", text: "Start checks" }] }, held: [{ ...data.held[0], state: "used" }] });
  expect(revised).toContain("blocked: Check receipts");
  expect(revised).toContain("next: Start checks");
  expect(revised).not.toMatch(/decision-db|ask-0|example-send/);
});

it("points to the full invocation instead of rendering a partial approved command", () => {
  const data = fixture("Check");
  data.held = [{ id: "large", kind: "send", state: "approved",
    invocation: { ...act, input: { command: "NO-PARTIAL-REPLAY " + "🧭".repeat(300) } } }];
  const text = renderStanding(data);
  expect(text).not.toContain("NO-PARTIAL-REPLAY");
  expect(text).toContain('tavern_grant with id large');
});
