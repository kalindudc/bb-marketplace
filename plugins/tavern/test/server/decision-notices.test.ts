import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isHeld } from "../../src/core/held-acts.ts";
import { matchToolCall } from "../../src/core/matcher.ts";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { createQuest } from "../../src/store/quests.ts";
import { replaceKeeper } from "../../src/store/slots.ts";

const requester = "thr_requester", keeper = "thr_keeper", replacement = "thr_new_keeper";
const fakeHost = () => createFakePluginHost({ pluginId: TAVERN.pluginId, sdk: { threads: {
  send: async () => ({ delivery: "queued" }), get: async ({ threadId }) => makeThreadResponse({ id: threadId, status: "idle" }),
} } });
let f: ReturnType<typeof fakeHost>;
let db: ReturnType<typeof registerTavern>;
beforeEach(() => {
  f = fakeHost();
  db = registerTavern(f.bb, TAVERN);
});
afterEach(async () => { await f.harness.lifecycle.dispose(); vi.restoreAllMocks(); });
const call = <T = unknown>(name: string, input: unknown) => f.harness.behavior.callRpc(name, input) as Promise<T>;
const cli = (args: string[], threadId?: string) => f.harness.behavior.runCli(["settings", ...args], threadId && { threadId } || undefined);
const setting = async (threadId = requester) => {
  const set = await cli(["set", "alwaysAsk=merge"], threadId);
  expect(set.exitCode).toBe(0);
  return { id: JSON.parse(set.stdout!).confirmation as string, version: 1 };
};
const answer = (card: { id: string; version: number }, action: "approve" | "decline") => call("settings.answer", { ...card, answer: { action } });
const report = (id: string, action = "apply", message = "Invalid RPC input\nTry again.") => call("decisions.reportFailure", { kind: "settings", id, action, message });
const sends = () => f.harness.inspection.sdk.callsTo("threads.send").map(([input]) => input);
const sweep = () => sweepOutbox(db, f.bb.sdk.threads.send, TAVERN);

it("reports a client validation failure without an answer reaching Tavern and coalesces concurrent repeats", async () => {
  const card = await setting();
  await Promise.all([report(card.id), report(card.id)]);
  expect(sends()).toEqual([{ threadId: requester, mode: "steer-if-active", input: [{
    type: "text", mentions: [], visibility: "agent-only", text: `Your settings card ${card.id} (alwaysAsk): the user's Apply changes failed: Invalid RPC input Try again. Nothing was applied; the card is still pending.`,
  }] }]);
  expect(await call("settings.pending", {})).toMatchObject([card]);
  expect(JSON.parse((await cli(["get", "alwaysAsk"])).stdout!)).not.toBe("merge");
});

it("puts the field and failing validation in the wake, not the full SDK error dump", async () => {
  const { id } = await setting();
  const sdkError = JSON.stringify([{ code: "invalid_union", path: [], message: "Invalid input", errors: [[
    { code: "invalid_type", path: [], message: "Invalid input: expected string, received object" },
    { code: "invalid_union", path: ["pinReview"], message: "Invalid input", errors: [[
      { code: "invalid_type", path: [], message: "Invalid input: expected string, received undefined" },
    ]] },
  ]] }], null, 2);
  await report(id, "apply", sdkError);
  expect(sends()[0]).toMatchObject({ input: [{ text: expect.stringContaining("Invalid input at pinReview: expected string, received undefined.") }] });
  expect(sends()[0]).not.toMatchObject({ input: [{ text: expect.stringContaining("invalid_union") }] });
});

it("uses the configured window and clips UTF-8 without folding a different action", async () => {
  const card = await setting();
  const now = vi.spyOn(Date, "now");
  const at = Date.now();
  await cli(["set", "decisionFailureWindowSeconds=2", "askTextBytes=100"]);
  now.mockReturnValue(at);
  const message = "é".repeat(800);
  await report(card.id, "apply", message);
  now.mockReturnValue(at + 1999);
  await report(card.id, "apply", message);
  await report(card.id, "decline", message);
  now.mockReturnValue(at + 2000);
  await report(card.id, "apply", message);
  expect(sends()).toHaveLength(3);
  expect(sends()[0]).toMatchObject({ input: [{ text: expect.stringContaining("é".repeat(48) + "…") }] });
  expect(sends()[0]).not.toMatchObject({ input: [{ text: expect.stringContaining("é".repeat(49)) }] });
});

it("refuses plugin callers and ignores unknown cards", async () => {
  const card = await setting();
  const input = { kind: "settings", id: card.id, action: "apply", message: "Rejected" };
  await expect(f.harness.behavior.callRpc("decisions.reportFailure", input,
    { experimental_caller: { kind: "plugin", pluginId: "fixture" } })).rejects.toThrow(/Tavern client/);
  await report("11052171-8d12-4b1f-ba1c-dfbbfe776db4");
  expect(sends()).toEqual([]);
});

it("sends a Keeper's refused answer once through the paused outbox and follows replacement", async () => {
  const quest = createQuest(db, { kind: "quest", shortName: "work", title: "Work", mandate: "Check", keeper: { name: "Keeper", threadId: keeper } }, Date.now());
  await f.harness.behavior.callAgentTool("tavern_ask", { action: "ask", draft: {
    question: "Which option?", why: "Pick one.", meanwhile: "No changes.", options: [{ label: "Alpha", detail: "First choice" }], recommendation: 1,
  } }, { threadId: keeper });
  const [ask] = await call<{ id: string; version: number }[]>("ask.list", {});
  let refusal = "";
  await call("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option: 2 } })
    .catch((error: Error) => { refusal = error.message; });
  expect(refusal).toMatch(/option/i);
  const failure = { kind: "ask", id: ask.id, action: "option-2", message: refusal };
  await call("pause.pause", { questId: quest.questId });
  await call("decisions.reportFailure", failure);
  await call("decisions.reportFailure", failure);
  await sweep();
  expect(sends()).toHaveLength(0);
  replaceKeeper(db, quest.questId, 1, replacement, "New lead", Date.now());
  await call("pause.resume", { questId: quest.questId });
  await sweep();
  await sweep();
  expect(sends()).toHaveLength(1);
  expect(sends()[0]).toMatchObject({ threadId: replacement, input: [{ text: expect.stringContaining(`Answer with option 2 failed: ${refusal}`) }] });
  expect(await call("ask.get", { id: ask.id })).toMatchObject({ status: "open", answer: null });
  await call("ask.answer", { id: ask.id, version: ask.version, answer: { action: "option", option: 1 } });
  await sweep();
  expect(sends()).toHaveLength(2);
  expect(sends()[1]).toMatchObject({ threadId: replacement, input: [{ text: expect.stringContaining("Answer to “Which option?”: Alpha") }] });
});

it("notifies a non-member of a settings apply, decline and stale answer without echoing stale as a second failure", async () => {
  const declined = await setting();
  const pinReview = "a".repeat(64);
  await call("settings.answer", { ...declined, pinReview, answer: { action: "decline" } });
  const stale = await setting();
  await cli(["set", "alwaysAsk=send"]);
  let refusal = "";
  await call("settings.answer", { ...stale, pinReview, answer: { action: "approve" } })
    .catch((error: Error) => { refusal = error.message; });
  expect(refusal).toMatch(/changed since/);
  await report(stale.id, "apply", refusal);
  const applied = await setting();
  await Promise.allSettled([answer(applied, "approve"), answer(applied, "approve")]);
  expect(sends()).toEqual([
    `The user declined your settings card ${declined.id}: alwaysAsk. Nothing was applied.`,
    `The user's Apply changes for your settings card ${stale.id} (alwaysAsk) failed: ${refusal} The card is no longer pending.`,
    `The user applied your settings card ${applied.id}: alwaysAsk.`,
  ].map(text => ({ threadId: requester, mode: "steer-if-active", input: [{ type: "text", text, mentions: [], visibility: "agent-only" }] })));
  expect(JSON.parse((await cli(["get", "alwaysAsk"])).stdout!)).toBe("merge");
});

it("names each exact setup call on approval and decline, even without a quest", async () => {
  const commands = ["kubectl --context production apply -f test.yaml", "gh auth status --show-token"];
  const ids = ["9577a97e-fdca-4df5-9f6b-b77bdd5def70", "0677a97e-fdca-4df5-9f6b-b77bdd5def70"];
  db.prepare("INSERT INTO setup_threads (thread_id, started_at) VALUES (?, ?)").run(requester, Date.now());
  for (const [i, command] of commands.entries()) {
    const match = matchToolCall("bash", { command }, { cwd: "/scratch" });
    if (!isHeld(match)) throw new Error("Expected a held test call.");
    db.prepare("INSERT INTO setup_holds (id, thread_id, digest, exact_act, state) VALUES (?, ?, ?, ?, 'waiting')")
      .run(ids[i], requester, match.act.digest, JSON.stringify(match));
  }
  const approve = { id: ids[0], threadId: requester, approve: true };
  await expect(call("setup.answerHold", approve)).resolves.toEqual({ approved: true });
  await expect(call("setup.answerHold", approve)).rejects.toThrow(/no longer open/);
  await expect(call("setup.answerHold", { id: ids[1], threadId: requester, approve: false })).resolves.toEqual({ approved: false });
  expect(sends()).toMatchObject([
    { threadId: requester, mode: "steer-if-active", input: [{ visibility: "agent-only", text: 'Approved once: `kubectl --context production apply -f test.yaml` (in /scratch).\nRepeat the original call exactly once, as written.' }] },
    { threadId: requester, mode: "steer-if-active", input: [{ visibility: "agent-only", text: 'Declined: `gh auth status --show-token` (in /scratch). Leave this call stopped.' }] },
  ]);
});

it("uses the outbox for a member's settings outcome and says nothing on requester withdrawal", async () => {
  createQuest(db, { kind: "quest", shortName: "work", title: "Work", mandate: "Check", keeper: { name: "Keeper", threadId: keeper } }, Date.now());
  const withdrawn = await setting(keeper);
  expect((await cli(["withdraw", withdrawn.id], keeper)).exitCode).toBe(0);
  const applied = await setting(keeper);
  await answer(applied, "approve");
  expect(sends()).toEqual([]);
  await sweep();
  expect(sends()).toHaveLength(1);
  expect(sends()[0]).toMatchObject({ threadId: keeper, input: [{ text: `The user applied your settings card ${applied.id}: alwaysAsk.` }] });
});
