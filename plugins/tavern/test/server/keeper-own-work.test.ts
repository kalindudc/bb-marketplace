// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import { registerJournal } from "../../src/server/journal";
import type { PlanInput } from "../../src/server/keeper/service";
import { registerTools } from "../../src/server/tools";
import { setup } from "./runtime-fixture";
import { planInput, seedQuest } from "./support";

const dbs: ReturnType<typeof setup>["k"]["store"]["db"][] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.close(); });
const smith = { classId: "smith", characterId: null, model: null, purpose: "Build", waypointIds: ["w1"] };
const proof = [{ kind: "note", ref: "Observed result", detail: "The check passed" }];
const options = [
  { id: "approve", label: "Approve", detail: "Proceed with this action", recommended: true },
  { id: "deny", label: "Decline", detail: "Do not proceed", recommended: false },
];

async function fixture() {
  const f = setup();
  dbs.push(f.k.store.db);
  f.bb.sdk.threads.getPluginMetadata = async () => ({});
  const journal = registerJournal(f.bb, f.k.store.db, {
    roleOf: id => f.runtime.journalRole(id), invalidate: () => {},
    keeperWaypointCall: (id, input) => f.k.journalWaypointCall(id, input),
  });
  Object.assign(f.port, journal);
  registerTools(f.bb, f.runtime);
  const q = await seedQuest(f.k, "lead", "Build and check", "Build");
  const plan = planInput(q.id);
  const waypoint = { ...plan.waypoints[0]!, check: "keeper" as const, owner: null };
  const run = (name: string, input: unknown) => f.harness.behavior.invokeAgentTool(name, input, { threadId: "lead" });
  const propose = (owner: string | null, party: PlanInput["party"] = plan.party) =>
    f.runtime.plan("lead", { ...plan, waypoints: [{ ...waypoint, owner }], party });
  const greenlight = () => f.runtime.answerAsk(f.k.store.openAsks("lead", q.id).find(a => a.kind === "greenlight")!.id, "approve", null, "page", true);
  const submit = async () => {
    await run("journal", { action: "add", description: "Did the work myself" });
    const id = journal.get("lead").entries.at(-1)!.id;
    await expect(run("journal", { action: "link", id, link: { boardQuestId: q.id, waypointId: "w1" } })).resolves.toContain("linked");
    await expect(run("journal", { action: "done", id, evidence: proof })).resolves.toContain("done");
    return () => run("journal", { action: "verify", id, reason: "Read the evidence" });
  };
  const ask = async (holds: string[]) => {
    await run("tavern_ask", { boardQuestId: q.id, kind: "decision", question: "May I record this action?", why: "Confirm the action",
      meanwhile: "Wait for your answer", holds, options });
    return f.k.store.openAsks("lead", q.id).find(a => a.kind === "decision")!;
  };
  const state = () => f.k.summary(q.id).waypoints[0]?.state;
  return { ...f, q, waypoint, plan, run, propose, greenlight, submit, ask, state };
}

it("PA: settles the Keeper's own entry only after a separate user act approval", async () => {
  const f = await fixture();
  await f.propose("lead");
  await f.greenlight();
  const verify = await f.submit();
  await expect(verify()).resolves.toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/tavern_ask.*w1.*Warden/) }] });
  const ask = await f.ask(["w1"]);
  await f.runtime.answerAsk(ask.id, "approve", null, "page", true);
  await expect(verify()).resolves.toContain("Accepted w1");
  expect(f.k.summary(f.q.id).waypoints[0]).toMatchObject({ state: "accepted", checkedBy: [] });
  await f.run("tavern_wrap", { boardQuestId: f.q.id, outcome: "Done", left: "", next: [] });
  expect(f.k.store.openAsks("lead", f.q.id)).toMatchObject([{ effect: { type: "conclude" } }]);
});

it("PB: a Ranger-only plan does not authorize the Keeper to accept its work", async () => {
  const f = await fixture();
  await f.runtime.plan("lead", { ...f.plan, waypoints: [
    { ...f.waypoint, owner: "keeper" }, { ...f.waypoint, id: "w2", owner: "ranger", title: "Scout" },
  ], party: [{ ...smith, classId: "ranger", purpose: "Scout", waypointIds: ["w2"] }] });
  expect(f.k.quest(f.q.id)).toMatchObject({ planVersion: 1, greenlitVersion: null });
  const verify = await f.submit();
  await expect(verify()).resolves.toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/tavern_ask.*w1.*Warden/) }] });
  expect(f.state()).toBe("reported");
});

it("PC: a greenlit Smith plan does not authorize accepting the Keeper's work after an owner change", async () => {
  const f = await fixture();
  await f.propose("smith", [smith]);
  await f.greenlight();
  await f.propose("lead");
  expect(f.k.quest(f.q.id)).toMatchObject({ planVersion: 2, greenlitVersion: 1 });
  const verify = await f.submit();
  await expect(verify()).resolves.toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/tavern_ask.*w1.*Warden/) }] });
  expect(f.state()).toBe("reported");
});

it("keeps a submitted maker's evidence after naming the Keeper, even with a user-approved act", async () => {
  const f = await fixture();
  await f.propose("smith", [smith]);
  await f.greenlight();
  const maker = await f.runtime.hire("lead", "project", { classId: "smith", boardQuestId: f.q.id, waypointId: "w1", title: "Build",
    brief: { outcome: "Build the feature", mode: "make-it-work", outOfScope: "Merging", doneWhen: "Checks pass", context: [], questions: [], timeboxMinutes: null } });
  const id = f.k.journal.linkedEntries(f.q.id).find(e => e.threadId === maker.threadId)!.id;
  await f.harness.behavior.invokeAgentTool("journal", { action: "done", id, evidence: proof }, { threadId: maker.threadId });
  await f.propose("keeper");
  const verify = await f.submit();
  const ask = await f.ask(["w1"]);
  await f.runtime.answerAsk(ask.id, "approve", null, "page", true);
  await expect(verify()).resolves.toMatchObject({ isError: true });
  expect(f.k.summary(f.q.id).waypoints[0]).toMatchObject({ state: "reported", ownerMember: { threadId: maker.threadId } });
  await expect(f.run("journal", { action: "verify", id, threadId: maker.threadId, reason: "Read the maker's evidence" })).resolves.toContain("Accepted w1");
});

it("does not let the Keeper accept its own entry on an unhired Smith's waypoint, even with act approval", async () => {
  const f = await fixture();
  await f.propose("smith", [smith]);
  await f.greenlight();
  const verify = await f.submit();
  const ask = await f.ask(["w1"]);
  await f.runtime.answerAsk(ask.id, "approve", null, "page", true);

  await expect(verify()).resolves.toMatchObject({ isError: true,
    content: [{ text: expect.stringMatching(/not current work on w1.*assigned maker/) }] });
  expect(f.k.summary(f.q.id).waypoints[0]).toMatchObject({ owner: "smith", ownerMember: null, state: "planned", evidenceCount: 0 });
});

it("does not alias an outside owner named keeper", async () => {
  const f = await fixture();
  const plan = await f.runtime.plan("lead", { ...f.plan, waypoints: [{ ...f.waypoint, actor: "outside", owner: "keeper" }] });
  expect(plan.waypoints[0]?.owner).toBe("keeper");
});

it.each(["greenlight only", "denied", "unheld", "unanswered", "keeper", "default", "preapproval", "another quest"] as const)(
  "PD: refuses the Keeper's submission on an unstaffed Smith slot with %s approval", async approval => {
    const f = await fixture();
    await f.propose("this-keeper", [smith]);
    await f.greenlight();
    const verify = await f.submit();
    if (approval !== "greenlight only") {
      const ask = await f.ask(approval === "unheld" ? [] : ["w1"]);
      if (approval === "denied" || approval === "unheld")
        await f.runtime.answerAsk(ask.id, approval === "denied" ? "deny" : "approve", null, "page", true);
      else if (approval !== "unanswered") f.k.store.put("asks", ask.id, {
        ...ask, state: approval === "default" ? "defaulted" : "answered",
        ...(approval === "another quest" ? { boardQuestId: "another-quest" } : {}),
        answer: { by: approval === "another quest" ? "user" : approval, optionId: "approve", via: approval === "default" ? "timer" : "page", at: f.time(), note: null },
      });
    }
    await expect(verify()).resolves.toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/tavern_ask.*w1.*Warden/) }] });
    expect(f.state()).toBe("reported");
  },
);
