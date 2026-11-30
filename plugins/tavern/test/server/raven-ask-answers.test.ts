// @vitest-environment node
import { expect, it, vi } from "vitest";
import { ASK_KINDS, type Ask } from "../../src/shared/schema";
import { DEFAULT_SETTINGS } from "../../src/shared/settings";
import { rpcContract } from "../../src/shared/contract";
import { setup } from "./runtime-fixture";
import { planInput, seedQuest } from "./support";

const source = "/trusted/read", reply = "/trusted/reply";
const link = "https://chat.example/notes/42";
const signal = new AbortController().signal;
const options = [{ id: "approve", label: "Accept the change", detail: "Use the new note.", recommended: false },
  { id: "deny", label: "Keep what we have", detail: "Leave the note alone.", recommended: false }];

async function fixture() {
  const f = setup();
  f.k.settings = () => ({ ...DEFAULT_SETTINGS, ravens: { ...DEFAULT_SETTINGS.ravens, home: "lead", source, reply } });
  f.runtime.config = () => f.k.settings();
  const r = f.runtime.ravens;
  const command = vi.spyOn(r as unknown as { command: (path: string, op: { text: string }) => Promise<unknown> }, "command").mockResolvedValue({ read: null });
  const quest = await seedQuest(f.k, "lead", "Check the draft", "Draft");
  await r.ingest(source, { me: "human", cursor: "start", items: [{ id: "initial", kind: "raven", by: "human", at: f.time(), link,
    line: "raven@tavern Check the draft", links: [], ravenIds: [] }] });
  const [raven] = f.k.store.all("ravens");
  const id = raven!.id;
  await r.takeUp("lead", id, { boardQuestId: quest.id });
  let seq = 0;
  const tell = (response: string, patch: { typed?: boolean; by?: string; itemId?: string; at?: number } = {}) => {
    f.advance(1);
    return r.ingest(source, { me: "human", cursor: String(++seq), items: [{ id: patch.itemId ?? `reply-${seq}`, kind: "answer",
      by: patch.by ?? "human", typed: patch.typed ?? true, at: patch.at ?? f.time(), link, line: `raven@tavern ${response}`, links: [], ravenIds: [id] }] });
  };
  const offer = async () => { await r.reply("lead", id, "Please choose.", signal); return command.mock.lastCall![1].text; };
  const open = (kind: Ask["kind"] = "decision", overrides: Partial<Ask> = {}) => {
    const ask: Ask = { id: `ask-${++seq}`, keeperThreadId: "lead", boardQuestId: quest.id, question: "Change the draft?", why: "Your call.",
      kind, options, meanwhile: "Nothing.", holds: [], proceedAt: null, draft: null, state: "open", answer: null, effect: { type: "decision" }, createdAt: f.time(), ...overrides };
    f.k.store.put("asks", ask.id, ask);
    return ask;
  };
  return { ...f, id, quest, tell, offer, open, command };
}

it.each(["approve", "approved", "yes", "ok", "Accept the change", "decline", "Keep what we have"])("records an authenticated %s answer and wakes promptly", async label => {
  const f = await fixture(), ask = f.open();
  const wake = vi.spyOn(f.runtime, "wakeKeeper").mockResolvedValue();
  expect(await f.offer()).toContain("Accept the change");
  await f.tell(`${f.id} ${label}`, { itemId: "typed-note" });
  const optionId = /decline|Keep/.test(label) ? "deny" : "approve";
  expect(f.k.store.get("asks", ask.id)?.answer).toMatchObject({ optionId, via: "raven", by: "user", surface: "user-configured raven source" });
  expect(f.k.store.events().find(e => e.type === "ask.answered")).toMatchObject({ actor: { kind: "user" }, data: {
    askId: ask.id, via: "raven", answeredBy: "user", authority: { surface: "user-configured raven source", references: { askId: ask.id, ravenId: f.id, itemId: "typed-note", link } },
  } });
  expect(wake).toHaveBeenCalledWith("lead", expect.any(String));
  expect(rpcContract.answerAsk.input.safeParse({ askId: ask.id, optionId, note: null, via: "raven" }).success).toBe(false);
});

it.each(ASK_KINDS)("does not require a special raven allowlist for %s", async kind => {
  const f = await fixture(), ask = f.open(kind);
  const apply = vi.spyOn(f.runtime, "answerAsk").mockResolvedValue({ pendingArchives: [] });
  await f.offer();
  await f.tell(`${f.id} deny`);
  expect(apply).toHaveBeenCalledWith(ask.id, "deny", null, "raven", true, "user-configured raven source", expect.objectContaining({ act: "answerAsk" }));
});

it("applies greenlight through the real planner and does not mix up two open asks", async () => {
  const f = await fixture();
  f.k.plan("lead", planInput(f.quest.id));
  const [greenlight] = f.k.store.openAsks("lead", f.quest.id);
  const other = f.open();
  const sent = await f.offer();
  expect(sent).toContain(`${f.id}.1`);
  expect(sent).toContain(`${f.id}.2`);
  await f.tell(`${f.id} approved`);
  expect(f.k.store.get("asks", greenlight!.id)?.state).toBe("open");
  expect(f.k.store.get("asks", other.id)?.state).toBe("open");
  expect(await f.offer()).toContain(`${f.id}.1`);
  await f.tell(`${f.id}.1 approved`);
  expect(f.k.quest(f.quest.id).greenlitVersion).toBe(1);
  expect(f.k.store.get("asks", other.id)?.state).toBe("open");
});

it("does not accept a different author, an untyped item, or an option ambiguity", async () => {
  const f = await fixture();
  const ask = f.open("decision", { options: [...options, { ...options[0]!, id: "other" }] });
  await f.offer();
  await f.tell(`${f.id} approve`, { by: "another-user" });
  expect(f.k.store.all("ravenAnswers")).toHaveLength(0);
  await f.tell(`${f.id} approve`, { typed: false });
  await f.tell(`${f.id} Accept the change`);
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
  expect(await f.offer()).toMatch(new RegExp(`Not applied:[\\s\\S]*${f.id}\\.1`));
  await f.tell(`${f.id}.1 approve`);
  expect(f.k.store.get("asks", ask.id)?.answer?.optionId).toBe("approve");
});

it.each(["withdrawn", "answered", "expired", "replaced", "changed"] as const)("refuses a %s ask without retargeting its handle", async state => {
  const f = await fixture(), ask = f.open("decision", state === "expired" ? { proceedAt: f.time() + 1 } : {});
  await f.offer();
  if (state === "changed") f.k.store.put("asks", ask.id, { ...ask, question: "A different choice?" });
  else if (state === "replaced") f.k.store.put("asks", ask.id, { ...ask, state: "withdrawn", replacedByAskId: f.open().id });
  else if (state !== "expired") f.k.store.put("asks", ask.id, { ...ask, state });
  const answer = vi.spyOn(f.runtime, "answerAsk");
  await f.tell(`${f.id}.1 approved`);
  expect(answer).not.toHaveBeenCalled();
  expect(await f.offer()).toContain("Not applied:");
});

it("answers the real side-quest placement card without creating a new chat route", async () => {
  const f = await fixture();
  f.k.receiveUser("lead", "Write a lantern guide", null, "outside-goal", f.time(), true);
  const route = f.k.route("lead", { kind: "new-quest", summary: "Lantern guide", notes: [] });
  const ask = f.k.offerQuestStart("lead", route.id, f.quest.id);
  expect(await f.offer()).toContain("side-quest");
  const routes = f.k.store.all("routes");
  await f.tell(`${f.id} side-quest`);
  expect(f.k.store.get("asks", ask.id)?.answer).toMatchObject({ by: "user", via: "raven", optionId: "side-quest" });
  expect(f.k.store.all("routes")).toEqual(routes);
  expect(f.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
});

it("cannot apply an ask answer after publication failed or the user turned answers off", async () => {
  const f = await fixture(), ask = f.open();
  f.command.mockRejectedValueOnce(new Error("no delivery"));
  await expect(f.offer()).rejects.toThrow("no delivery");
  await f.tell(`${f.id}.1 approve`);
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
  await f.offer();
  const off = f.k.settings();
  f.k.settings = () => ({ ...off, ravens: { ...off.ravens, answerAsks: false } });
  await f.tell(`${f.id}.1 approve`);
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
});

it("cannot replay a processed item or use an old reply for a newly offered ask", async () => {
  const f = await fixture(), first = f.open();
  await f.offer();
  await f.tell(`${f.id} approve`, { itemId: "one-typed-choice" });
  const oldTime = f.time();
  expect(f.k.store.get("asks", first.id)?.state).toBe("answered");
  f.advance(24 * 3_600_000 + 1);
  const second = f.open();
  await f.offer();
  await f.tell(`${f.id} approve`, { itemId: "one-typed-choice" });
  await f.tell(`${f.id} approve`, { at: oldTime });
  expect(f.k.store.get("asks", second.id)?.state).toBe("open");
});

it("rejects a cluster confirmation after the approval window", async () => {
  const f = await fixture(), issue = vi.fn(async () => {});
  f.runtime.scopes = { clusterGuardArmed: async () => true, issueClusterGrant: issue, refreshMergeApprovals: vi.fn() } as never;
  const ask = f.open("cluster-write", { target: { command: "kubectl --context demo apply -f lantern.yaml" } });
  await f.offer();
  await f.tell(`${f.id}.1 approved`);
  expect(f.k.store.get("asks", ask.id)?.clusterApproval).toBeDefined();
  await f.offer();
  f.advance(DEFAULT_SETTINGS.keepers.clusterGrantMinutes * 60_000);
  await f.tell(`${f.id}.2 confirm-run`);
  expect(f.k.store.get("asks", ask.id)?.answer).toBeNull();
  expect(issue).not.toHaveBeenCalled();
  expect(await f.offer()).toContain("confirmation window has closed");
});

it("requires separate typed replies for guarded approval and immediate confirmation", async () => {
  const f = await fixture();
  const issue = vi.fn(async () => {});
  f.runtime.scopes = { clusterGuardArmed: async () => true, issueClusterGrant: issue, refreshMergeApprovals: vi.fn() } as never;
  const ask = f.open("cluster-write", { options: options.map(o => o.id === "approve" ? { ...o, label: "Approve" } : o),
    target: { command: "kubectl --context demo apply -f lantern.yaml" }, change: "Update fixture", undo: "Restore fixture" });
  expect(await f.offer()).toContain("kubectl --context demo apply -f lantern.yaml");
  await f.tell(`${f.id}.1 confirm-run`);
  expect(f.k.store.get("asks", ask.id)?.clusterApproval).toBeUndefined();
  await f.tell(`${f.id}.1 approved; ${f.id}.1 confirm-run`, { itemId: "combined" });
  expect(f.k.store.get("asks", ask.id)?.clusterApproval).toBeUndefined();
  await f.tell(`${f.id}.1 approved`, { itemId: "first-step" });
  expect(f.k.store.get("asks", ask.id)).toMatchObject({ state: "open", answer: null, clusterApproval: { via: "raven" } });
  expect(issue).not.toHaveBeenCalled();
  expect(await f.offer()).toContain(`${f.id}.2`);
  await f.tell(`${f.id}.2 approved`);
  expect(issue).not.toHaveBeenCalled();
  await f.tell(`${f.id}.2 Run it now`);
  expect(f.k.store.get("asks", ask.id)?.answer).toMatchObject({ optionId: "confirm-run", by: "user", via: "raven" });
  expect(issue).toHaveBeenCalledTimes(1);
});
