// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { requireUserAct } from "../../src/server/authority";
import { actTargetDigest } from "../../src/scope/act-grants";
import { DEFAULT_SETTINGS } from "../../src/shared/settings";
import { registerTools } from "../../src/server/tools";
import { setup } from "./runtime-fixture";
import { seedQuest } from "./support";

const command = "kubectl --context demo --namespace tools apply -f sample.yaml";
const databases: ReturnType<typeof setup>["k"]["store"]["db"][] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

async function fixture(keeperLane = false, runThreadId = "lead") {
  const f = setup();
  databases.push(f.k.store.db);
  if (keeperLane) f.k.settings = () => ({ ...DEFAULT_SETTINGS, keepers: { ...DEFAULT_SETTINGS.keepers, alwaysAsk: [] } });
  registerTools(f.bb, f.runtime);
  const q = await seedQuest(f.k, "lead", "Update a fixture", "Update");
  if (runThreadId !== "lead") f.k.bind(runThreadId, "smith", "rowan", "project", {
    keeperThreadId: "lead", boardQuestId: q.id, waypointId: null, errand: true, title: "Update fixture",
    brief: { outcome: "Update the fixture", mode: "make-it-work", outOfScope: "Real environments", doneWhen: "Fixture is current", context: [], questions: [], timeboxMinutes: null },
  });
  const ask = f.k.ask("lead", {
    boardQuestId: q.id, kind: "cluster-write", effect: { type: "decision" }, question: "Update the fixture?", why: "The fixture is out of date.",
    runThreadId, target: { command }, change: "Replace the fixture.", undo: "Restore the previous fixture.", options: [], meanwhile: "Read the report.", holds: [],
  });
  const issueClusterGrant = vi.fn(async (_grant: unknown) => {});
  const wake = vi.spyOn(f.runtime, "wakeKeeper").mockResolvedValue();
  f.runtime.scopes = { api: { status: () => ({ threads: [] }) }, clusterGuardArmed: async () => true, issueClusterGrant, refreshMergeApprovals: vi.fn() } as never;
  const receipt = requireUserAct({ experimental_caller: { kind: "client" } } as never, "answerAsk");
  const userAnswer = (optionId = "run-now") => f.runtime.answerAsk(ask.id, optionId, null, "page", true, receipt.surface, receipt);
  const why = "The prior fixture is backed up; the command only changes demo/tools.";
  const decide = (optionId = "run-now") => f.harness.behavior.invokeAgentTool("tavern_decide", {
    askId: ask.id, optionId, boardQuestId: q.id, source: "keeper", unsure: false, reversible: true, text: "Run the checked fixture update",
    why, change: "Update the fixture.", audience: "demo/tools", undo: "Restore the previous fixture.",
  }, { threadId: "lead" });
  return { ...f, ask, issueClusterGrant, wake, userAnswer, decide, why };
}

it("takes one user answer and issues one exact grant even after duplicate answers", async () => {
  const f = await fixture();
  expect(f.ask).toMatchObject({ lane: "user", options: [{ id: "run-now", label: "Run it now" }, { id: "deny" }] });
  await expect(f.userAnswer("approve")).rejects.toThrow(/unknown option/i);
  expect(f.issueClusterGrant).not.toHaveBeenCalled();
  await Promise.all([f.userAnswer(), f.userAnswer()]);
  expect(f.issueClusterGrant).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    askId: f.ask.id, threadId: "lead", scope: "once", target: command, targetDigest: actTargetDigest(command), expiresAt: f.time() + 900_000,
  }));
  expect(f.k.store.get("asks", f.ask.id)?.answer).toMatchObject({ optionId: "run-now", by: "user" });
});

it.each(["lead", "member"])("records and delivers an exact grant for %s without a user answer", async runThreadId => {
  const f = await fixture(true, runThreadId);
  expect(f.ask.lane).toBe("keeper");
  await f.decide();
  expect(f.issueClusterGrant).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ threadId: runThreadId, target: command, scope: "once" }));
  expect(f.k.store.get("asks", f.ask.id)?.answer).toMatchObject({ by: "keeper", note: expect.stringContaining(f.why), keeperAuthority: "keepers.alwaysAsk" });
  for (const type of ["ask.answered", "decision.made"]) expect(f.k.store.events().find(e => e.type === type && e.data.askId === f.ask.id)?.data)
    .toMatchObject({ answeredBy: "keeper", keeperAuthority: "keepers.alwaysAsk" });
  expect(f.k.store.events().find(e => e.type === "ask.answered" && e.data.askId === f.ask.id)?.data).toMatchObject({
    clusterRun: true, target: { command }, clusterTargets: [{ context: "demo", namespace: "tools" }], undo: "Restore the previous fixture.",
  });
});

it("revokes an unused Keeper grant before Undo without reopening the original approval", async () => {
  const f = await fixture(true);
  const revoke = vi.fn(async (_threadId: string, _askId: string) => {});
  Object.assign(f.runtime.scopes!, { revokeClusterGrant: revoke });
  await f.decide();
  const decision = f.k.store.all("decisions").find(row => row.askId === f.ask.id)!;
  const receipt = requireUserAct({ experimental_caller: { kind: "client" } } as never, "undoDecision");
  await f.runtime.undoDecision(decision.id, receipt);
  expect(revoke).toHaveBeenCalledExactlyOnceWith("lead", f.ask.id);
  expect(f.k.store.get("asks", f.ask.id)).toMatchObject({ state: "answered" });
  expect(f.k.store.get("asks", f.ask.id)?.clusterGrantExpiresAt).toBeUndefined();
  expect(f.k.store.get("decisions", decision.id)?.undone).toBe(true);
});

it("revokes only unused Keeper grants when the user rechecks cluster writes", async () => {
  const f = await fixture(true);
  const base = f.k.settings();
  const revokeClusterGrant = vi.fn(async (_threadId: string, _askId: string) => {});
  Object.assign(f.runtime.scopes!, { revokeClusterGrant, api: { status: () => ({ threads: [] }), mode: () => base.scopes.mode }, refreshRavenGuards: vi.fn(), refreshCommunication: vi.fn(), refreshPullRequestPolicies: vi.fn() });
  vi.spyOn(f.runtime, "config").mockImplementation(() => f.k.settings());
  f.runtime.settingsChanged();
  await f.decide();
  const userAsk = f.k.ask("lead", { ...f.ask, effect: { type: "decision" }, target: { command: command.replace("sample.yaml", "other.yaml") } });
  const receipt = requireUserAct({ experimental_caller: { kind: "client" } } as never, "answerAsk");
  await f.runtime.answerAsk(userAsk.id, "run-now", null, "page", true, receipt.surface, receipt);
  f.k.settings = () => ({ ...base, keepers: { ...base.keepers, alwaysAsk: ["cluster-write"] } });
  f.runtime.settingsChanged();
  await vi.waitFor(() => expect(f.k.store.get("asks", f.ask.id)?.clusterGrantExpiresAt).toBeUndefined());
  expect(revokeClusterGrant).toHaveBeenCalledExactlyOnceWith("lead", f.ask.id);
  expect(f.k.store.get("asks", userAsk.id)?.clusterGrantExpiresAt).toBeGreaterThan(f.time());
});

it("refuses a Keeper run while cluster writes are listed in Always ask", async () => {
  const f = await fixture();
  await expect(f.decide()).rejects.toThrow(/belongs to the user/);
  expect(f.issueClusterGrant).not.toHaveBeenCalled();
  expect(f.k.store.get("asks", f.ask.id)?.state).toBe("open");
});
