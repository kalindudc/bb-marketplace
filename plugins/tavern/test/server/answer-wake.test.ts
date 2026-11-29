// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerCli } from "../../src/server/cli";
import { LimitPolicy } from "../../src/server/limit-policy";
import { LIMITS } from "../../src/server/limits";
import { registerRpc } from "../../src/server/rpc";
import { queued049 } from "./dispatch-fixture";
import { makeThreadResponse } from "./host";
import { setup } from "./runtime-fixture";
import { planInput, putQuestFixture, seedQuest } from "./support";

const fixtures: ReturnType<typeof setup>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.runtime.settleWakes();
    f.k.store.db.close();
  }
});

async function fixture() {
  const f = setup();
  fixtures.push(f);
  registerRpc(f.bb, f.runtime);
  registerCli(f.bb, f.runtime);
  const quest = await seedQuest(f.k, "lead", "Update the handbook", "Handbook");
  f.advance(f.runtime.config().knobs.afterMessageHoldSeconds * 1000);
  const ask = (askId: string, optionId: string, via: "page" | "chat" | "banner" = "page") =>
    f.harness.invokeRpc("answerAsk", { askId, optionId, note: null, via });
  const status = (status: "idle" | "active") => {
    f.bb.sdk.threads.get = async ({ threadId }) => makeThreadResponse({ id: threadId, status, environmentId: "env" });
  };
  const ticks = () => f.harness.inspection.sdk.callsTo("threads.send")
    .flatMap(call => (call.args[0] as { input: { text: string }[] }).input.map(item => item.text))
    .filter(text => text.startsWith("[Tavern tick]"));
  const cooldown = () => f.k.store.patch("lead", { tickAt: f.time() });
  let mergeNumber = 0;
  const merge = () => f.k.ask("lead", {
    boardQuestId: quest.id, kind: "merge", question: `Merge handbook update ${++mergeNumber}?`, why: "Review is complete",
    target: { commit: "a".repeat(40) }, meanwhile: "Wait for approval", holds: [], effect: { type: "decision" },
    options: [{ id: "approve", label: "Approve", detail: "Allow the merge", recommended: false }],
  });
  return { ...f, quest, ask, status, ticks, cooldown, merge };
}

function propose(f: Awaited<ReturnType<typeof fixture>>, optional = false) {
  const plan = planInput(f.quest.id);
  f.k.plan("lead", { ...plan, waypoints: plan.waypoints.map(w => ({ ...w, optional })) });
  return f.k.store.openAsks("lead", f.quest.id).find(ask => ask.kind === "greenlight")!;
}

describe.each(["page", "chat", "banner", "cli"] as const)("greenlight via %s", via => {
  it.each(["idle", "cooldown", "active during cooldown"] as const)("delivers once when the Keeper is %s", async state => {
    const f = await fixture();
    const greenlight = propose(f);
    const cursor = f.k.store.runtime("lead").cursor;
    if (state !== "idle") f.cooldown();
    if (state === "active during cooldown") f.status("active");

    if (via === "cli") {
      const result = await f.harness.inspection.registrations.cli[0]!.run(["ask", greenlight.id, "approve"], {});
      expect(result).toMatchObject({ exitCode: 0, stdout: "Answer recorded." });
    } else await f.ask(greenlight.id, "approve", via);
    await f.runtime.settleWakes();

    expect(f.k.quest(f.quest.id).phase).toBe("build");
    expect(f.k.store.get("asks", greenlight.id)?.answer).toMatchObject({ by: "user", optionId: "approve", via });
    const event = f.k.store.events("lead").find(e => e.type === "ask.answered" && e.data.askId === greenlight.id)!;
    expect(event).toMatchObject({ actor: { kind: "user" } });
    if (state === "active during cooldown") {
      expect(f.ticks()).toHaveLength(0);
      expect(f.k.store.runtime("lead").cursor).toBe(cursor);
      f.status("idle");
      f.advance(LIMITS.sweepMs);
      await f.runtime.tick("lead");
    }
    const prompt = f.ticks();
    const afterWake = f.k.store.runtime("lead").cursor;
    f.advance(f.runtime.config().knobs.tickSeconds * 1000);
    await f.runtime.tick("lead");
    expect(f.ticks()).toHaveLength(1);
    expect(f.ticks()[0]).toContain("Party approved: hire it now, critical path first.");
    expect(f.k.store.runtime("lead").cursor).toBeGreaterThanOrEqual(event.id);
    expect(prompt).toHaveLength(1);
    expect(afterWake).toBeGreaterThanOrEqual(event.id);
  });
});

it("delivers an answer that arrived after an earlier wake built its digest", async () => {
  const f = await fixture(), greenlight = propose(f);
  let lookedUp!: () => void, release!: () => void;
  const lookupStarted = new Promise<void>(resolve => { lookedUp = resolve; });
  const canContinue = new Promise<void>(resolve => { release = resolve; });
  const get = f.bb.sdk.threads.get;
  f.bb.sdk.threads.get = async input => {
    lookedUp();
    await canContinue;
    return get(input);
  };
  f.k.store.event(f.time(), "lead", f.quest.id, "report.filed", "Handbook review ready.");
  await lookupStarted;
  try { await f.ask(greenlight.id, "approve"); }
  finally { release(); }
  await f.runtime.settleWakes();
  expect(f.ticks()).toHaveLength(1);
  expect(f.ticks()[0]).not.toContain("Party approved");
  expect(f.runtime.pendingNews("lead")).toBe(1);

  f.advance(LIMITS.sweepMs);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(2);
  expect(f.ticks()[1]).toContain("Party approved: hire it now, critical path first.");
});

it("keeps the conversation hold even with an unread user answer", async () => {
  const f = await fixture(), greenlight = propose(f);
  f.k.store.patch("lead", { userAt: f.time() });
  f.advance(f.runtime.config().knobs.afterMessageHoldSeconds * 1000 - LIMITS.sweepMs);
  f.cooldown();
  await f.ask(greenlight.id, "approve");
  await f.runtime.settleWakes();
  expect(f.ticks()).toHaveLength(0);
  expect(f.runtime.pendingNews("lead")).toBe(1);
  f.advance(LIMITS.sweepMs);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(1);
});

it("does not skip the cooldown for ordinary report wakes", async () => {
  const f = await fixture();
  f.cooldown();
  f.k.store.event(f.time(), "lead", f.quest.id, "report.filed", "Handbook review ready.");
  await f.runtime.settleWakes();
  f.advance(LIMITS.sweepMs);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(0);
  f.advance(f.runtime.config().knobs.tickSeconds * 1000);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(1);
});

it("keeps routine pacing for a standing greenlight preapproval", async () => {
  const f = await fixture();
  f.k.authority.preapprove(f.quest.id, { greenlight: { maxMembers: 1, classes: ["smith"] }, placement: false, conclude: false, endsAt: null },
    { act: "preapproveQuest", attribution: "user", surface: "page (client, unattested)" });
  const plan = planInput(f.quest.id);
  f.cooldown();
  f.k.plan("lead", { ...plan, reversible: true, waypoints: plan.waypoints.map(w => ({ ...w, acts: [{ kind: "workspace-write", path: "handbook.md" }] })) });
  await f.runtime.settleWakes();
  expect(f.k.quest(f.quest.id).phase).toBe("build");
  expect(f.k.store.events("lead").find(e => e.type === "ask.answered")).toMatchObject({ actor: { kind: "user" }, data: { answeredBy: "preapproval" } });
  expect(f.ticks()).toHaveLength(0);
  f.advance(f.runtime.config().knobs.tickSeconds * 1000);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(1);
});

it.each(["quest-page control", "ask answer"] as const)("delivers a review allowance once from the %s", async surface => {
  const f = await fixture();
  const review = new LimitPolicy(f.k).reviewAsk("lead", f.quest.id, 3, 3);
  f.cooldown();
  if (surface === "quest-page control") await f.harness.invokeRpc("allowReview", { id: f.quest.id });
  else await f.ask(review.id, "allow");
  await f.runtime.settleWakes();
  expect(f.k.quest(f.quest.id).reviewAllowance).toHaveLength(1);
  expect(f.ticks()).toHaveLength(1);
  const allowanceFacts = f.ticks()[0]!.split("\n").filter(line => line.startsWith('Fact (data): {"type":"review.allowed"'));
  if (surface === "quest-page control") {
    expect(allowanceFacts).toHaveLength(1);
    expect(JSON.parse(allowanceFacts[0]!.slice("Fact (data): ".length))).toMatchObject({
      text: `You allowed one more review for ${f.quest.title}.`, data: { boardQuestId: f.quest.id },
    });
  } else {
    expect(allowanceFacts).toHaveLength(0);
    expect(f.ticks()[0]).toContain('"optionId":"allow"');
  }
});

it("wakes during the routine cooldown for a merge approval", async () => {
  const f = await fixture();
  const merge = f.merge();
  f.cooldown();
  await f.ask(merge.id, "approve");
  await f.runtime.settleWakes();
  expect(f.ticks()).toHaveLength(1);
  expect(f.ticks()[0]).toContain('"kind":"merge","answer":{"optionId":"approve"');
});

it("wakes during the routine cooldown for Conclude", async () => {
  const f = await fixture();
  await f.ask(propose(f, true).id, "approve");
  await f.runtime.settleWakes();
  f.k.settle("lead", { boardQuestId: f.quest.id, waypointId: "w1", as: "skipped", reason: "The handbook was already current" });
  const closing = await f.runtime.proposeWrap("lead", f.quest.id, "The handbook is current", "");
  f.cooldown();
  await f.ask(closing.askId!, "conclude");
  await f.runtime.settleWakes();
  expect(f.k.quest(f.quest.id)).toMatchObject({ phase: "done", outcome: "concluded" });
  expect(f.ticks()).toHaveLength(2);
  expect(f.ticks()[1]).toContain('"kind":"conclude","answer":{"optionId":"conclude"');
});

it("restores routine pacing once the answer has been delivered", async () => {
  const f = await fixture();
  await f.ask(f.merge().id, "approve");
  await f.runtime.settleWakes();
  expect(f.ticks()).toHaveLength(1);

  f.advance(LIMITS.sweepMs);
  f.k.store.event(f.time(), "lead", f.quest.id, "report.filed", "Later report.");
  await f.runtime.settleWakes();
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(1);
  f.advance(f.runtime.config().knobs.tickSeconds * 1000);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(2);
});

it("batches several answers received during a turn into one tick after it", async () => {
  const f = await fixture();
  f.cooldown();
  f.status("active");
  const asks = [f.merge(), f.merge(), f.merge()];
  for (const ask of asks) await f.ask(ask.id, "approve");
  await f.runtime.settleWakes();
  for (let i = 0; i < 6; i++) {
    f.advance(LIMITS.sweepMs);
    await f.runtime.tick("lead");
  }
  expect(f.ticks()).toHaveLength(0);

  f.status("idle");
  f.advance(LIMITS.sweepMs);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(1);
  for (const ask of asks) expect(f.ticks()[0]).toContain(`"id":"${ask.id}","question"`);
  for (let i = 0; i < 6; i++) {
    f.advance(LIMITS.sweepMs);
    await f.runtime.tick("lead");
  }
  expect(f.ticks()).toHaveLength(1);
});

it("sends no extra tick while a previous answer's turn is running", async () => {
  const f = await fixture();
  for (let count = 1; count <= 3; count++) {
    f.status("idle");
    await f.ask(f.merge().id, "approve");
    await f.runtime.settleWakes();
    expect(f.ticks()).toHaveLength(count);
    f.status("active");
    await f.ask(f.merge().id, "approve");
    await f.runtime.settleWakes();
    f.advance(LIMITS.sweepMs);
    await f.runtime.tick("lead");
    expect(f.ticks()).toHaveLength(count);
    f.advance(LIMITS.sweepMs);
  }
});

it.each(["none", "paused", "Stop all", "succession fence", "manual stop", "retry window", "queued input"] as const)("keeps the unread answer behind the %s gate", async gate => {
  const f = await fixture(), ask = f.merge();
  f.cooldown();
  if (gate === "succession fence" || gate === "manual stop") f.status("active");
  if (gate === "paused") {
    const config = f.runtime.config();
    vi.spyOn(f.runtime, "config").mockReturnValue({ ...config, tavern: { ...config.tavern, paused: true } });
  }
  if (gate === "Stop all") vi.spyOn(f.runtime.stopAll, "reason").mockReturnValue("Practice stop");
  if (gate === "retry window") f.k.store.patch("lead", { tickRetryAt: f.time() + f.runtime.config().keepers.retryAfterSeconds * 1000 });
  if (gate === "queued input") f.bb.sdk.threads.queuedMessages.list = async () => [queued049("queued", "Check the glossary first.", f.time())];
  await f.ask(ask.id, "approve");
  await f.runtime.settleWakes();
  if (gate === "succession fence") vi.spyOn(f.runtime.succession.state, "fence").mockReturnValue({ kind: "preparing" });
  if (gate === "manual stop") f.k.store.patch("lead", { manualStopAt: f.time() });
  f.status("idle");
  for (let i = 0; i < 4; i++) {
    f.advance(LIMITS.sweepMs);
    await f.runtime.tick("lead");
  }
  expect(f.ticks()).toHaveLength(gate === "none" ? 1 : 0);
  if (gate !== "none") {
    const answer = f.k.store.events("lead").find(event => event.type === "ask.answered" && event.data.askId === ask.id)!;
    expect(f.k.store.runtime("lead").cursor).toBeLessThan(answer.id);
  }
});

it.each(["held", "archived"] as const)("does not lift routine pacing for an unread answer on a now %s quest", async state => {
  const f = await fixture();
  f.status("active");
  await f.ask(f.merge().id, "approve");
  await f.runtime.settleWakes();
  if (state === "held") f.k.setQuestHeld(f.quest.id, true, { kind: "user" });
  else {
    putQuestFixture(f.k.store, f.quest.id, { ...f.k.quest(f.quest.id), phase: "done", endedAt: f.time() });
    expect(f.k.archiveQuests([f.quest.id], true, { kind: "user" })).toBe(1);
  }
  f.status("idle");
  f.cooldown();
  f.k.store.event(f.time(), "lead", null, "promise.due", "Unrelated news");
  f.advance(LIMITS.sweepMs);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(0);
  f.advance(f.runtime.config().knobs.tickSeconds * 1000);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(1);
  expect(f.ticks()[0]).toContain("Unrelated news");
});

it("keeps routine pacing for a Keeper answer or a defaulted ask", async () => {
  const f = await fixture();
  f.cooldown();
  f.k.store.event(f.time(), "lead", f.quest.id, "ask.answered", "Keeper decided", { askId: "own", optionId: "approve", answeredBy: "keeper" }, { kind: "agent", threadId: "lead" });
  f.k.store.event(f.time(), "lead", f.quest.id, "ask.defaulted", "Default applied", { askId: "defaulted", optionId: "approve", answeredBy: "default" });
  await f.runtime.settleWakes();
  f.advance(LIMITS.sweepMs);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(0);
});

it("does not replace or re-deliver an answer when the button is clicked twice", async () => {
  const f = await fixture(), ask = f.merge();
  await f.ask(ask.id, "approve");
  await f.runtime.settleWakes();
  expect(f.ticks()).toHaveLength(1);
  f.advance(LIMITS.sweepMs);
  await f.ask(ask.id, "approve");
  await f.runtime.settleWakes();
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(1);
  expect(f.k.store.events("lead").filter(event => event.type === "ask.answered" && event.data.askId === ask.id)).toHaveLength(1);
});

it("does not record or deliver an answer to a withdrawn ask", async () => {
  const f = await fixture(), ask = f.merge();
  f.cooldown();
  f.k.withdrawAsk(ask.id, "no-longer-needed", f.time(), { kind: "tavern" }, "The merge is no longer needed.");
  await expect(f.ask(ask.id, "approve")).rejects.toThrow(/no longer open/);
  await f.runtime.settleWakes();
  f.advance(LIMITS.sweepMs);
  await f.runtime.tick("lead");
  expect(f.ticks()).toHaveLength(0);
  expect(f.k.store.events("lead").some(event => event.type === "ask.answered" && event.data.askId === ask.id)).toBe(false);
});

describe("greenlighting from an idle Keeper's chat", () => {
  it("wakes after the Keeper ended its turn waiting on a hand-back", async () => {
    const f = await fixture(), ask = propose(f);
    f.k.memory.note("lead", { kind: "waiting-on-user", boardQuestId: f.quest.id, text: "Waiting for plan approval", action: "Greenlight the plan", need: "Approve the plan to start building" });
    f.k.activity("lead", "working");
    f.runtime.updateThread(makeThreadResponse({ id: "lead", status: "idle", updatedAt: f.time() }));
    expect(f.k.member("lead")?.state).toBe("idle");
    await f.ask(ask.id, "approve", "chat");
    await f.runtime.settleWakes();
    expect(f.ticks()).toHaveLength(1);
    expect(f.ticks()[0]).toContain("Party approved: hire it now, critical path first.");
  });

  it("clears a recorded manual-stop quiet state without a separate message", async () => {
    const f = await fixture(), ask = propose(f);
    f.k.store.patch("lead", { manualStopAt: f.time() });
    await f.ask(ask.id, "approve", "chat");
    await f.runtime.settleWakes();
    expect(f.k.store.runtime("lead").manualStopAt).toBeNull();
    expect(f.ticks()).toHaveLength(1);
  });

  it("cannot clear repeated tick refusals just by greenlighting", async () => {
    const f = await fixture(), ask = propose(f);
    const { keepers, knobs } = f.runtime.config();
    for (let i = 0; i < keepers.failuresBeforeAsk; i++) f.runtime.tickRefused("lead", new Error("The host refused the automatic tick"));
    await f.ask(ask.id, "approve", "chat");
    await f.runtime.settleWakes();
    expect(f.k.quest(f.quest.id).phase).toBe("build");
    f.advance((keepers.retryAfterSeconds + knobs.tickSeconds + knobs.afterMessageHoldSeconds) * 1000);
    await f.runtime.tick("lead");
    expect(f.runtime.pendingNews("lead")).toBe(1);
    expect(f.ticks()).toHaveLength(0);

    f.k.receiveUser("lead", "The plan is approved.");
    expect(f.k.store.runtime("lead").tickRefusalCount).toBe(0);
    f.advance(knobs.afterMessageHoldSeconds * 1000);
    await f.runtime.tick("lead");
    expect(f.ticks()).toHaveLength(1);
    expect(f.ticks()[0]).toContain("Party approved: hire it now, critical path first.");
  });
});
