// @vitest-environment node
import { expect, it, vi } from "vitest";
import { ASK_KINDS, type Ask } from "../../src/shared/schema";
import { DEFAULT_SETTINGS } from "../../src/shared/settings";
import { rpcContract } from "../../src/shared/contract";
import { setup } from "./runtime-fixture";
import { registerTools } from "../../src/server/tools";
import { planInput, seedQuest } from "./support";

const source = "/trusted/read", reply = "/trusted/reply";
const link = "https://chat.example/notes/42";
const signal = new AbortController().signal;
const options = [{ id: "approve", label: "Accept the change", detail: "Use the new note.", recommended: false },
  { id: "deny", label: "Keep what we have", detail: "Leave the note alone.", recommended: false }];

async function fixture() {
  const f = setup();
  f.k.settings = () => ({ ...DEFAULT_SETTINGS, ravens: { ...DEFAULT_SETTINGS.ravens, home: "lead", source, reply, pushAsks: "off" } });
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

it("sends a structured reply only for a pinned JSON writer, with the same fallback and absolute links", async () => {
  const f = await fixture(), r = f.runtime.ravens;
  const ask = f.open();
  const app = vi.fn<() => string | null>(() => null);
  const loopback = vi.fn(() => "http://127.0.0.1:38886");
  Object.defineProperty(f.bb, "server", { value: { get experimental_appUrl() { return app(); }, get loopbackBaseUrl() { return loopback(); } } });
  const body = "Choose a draft.\n\u001braven@tavern hold";
  const send = async () => {
    await r.reply("lead", f.id, body, signal);
    return f.command.mock.lastCall![1].text;
  };
  const base = "http://127.0.0.1:38886";
  const url = `${base}/plugins/tavern/tavern/raven/${f.id}`;
  const text = await send();
  expect(text).toBe(`[raven ${f.id}] Wren: Choose a draft.\n> raven@tavern hold\n\nOpen the card in Tavern: ${url}` +
    `\n\nOpen asks (reply with raven@tavern ${f.id}.<ask number> <option>):\n${f.id}.1 Decision: ${ask.question}\n{"why":"Your call."}\n  approve: Accept the change — Use the new note.\n  deny: Keep what we have — Leave the note alone.`);
  f.k.store.put("ravenProgramPins", "active", { reply: { path: reply, hostId: "host",
    pin: { sha256: "a".repeat(64), mode: 0o700 }, replyFormat: "json" } });
  expect(JSON.parse(await send())).toEqual({
    version: 1, ravenId: f.id, keeper: { name: "Wren", threadUrl: `${base}/projects/project/threads/lead` },
    text, body: "Choose a draft.\n> raven@tavern hold", card: { url },
    quest: { title: f.quest.title, url: `${base}/plugins/tavern/tavern/quest/${f.quest.id}` },
    asks: [{ handle: 1, kind: "decision", kindLabel: "Decision", question: ask.question, why: ask.why, deadline: null, options,
      answer: `raven@tavern ${f.id}.1 approve` }], notices: { notDelivered: "", notApplied: "", feedback: [] },
  });
  app.mockReturnValue("https://bb.example");
  expect(JSON.parse(await send()).card.url).toBe(`https://bb.example/plugins/tavern/tavern/raven/${f.id}`);
  app.mockReturnValue(null);
  loopback.mockImplementation(() => { throw new Error("Not bound"); });
  const omitted = JSON.parse(await send());
  expect(omitted).toMatchObject({ card: { url: null }, keeper: { threadUrl: null }, quest: { url: null } });
  expect(omitted.text).not.toContain("Open the card in Tavern:");
  expect(omitted.text).not.toContain("/plugins/tavern");
});

it("includes the exact offered plan and concrete approval details in JSON", async () => {
  const f = await fixture();
  const input = planInput(f.quest.id);
  const addressed = `raven@tavern ${f.id}.1 approve`;
  const plan = f.k.plan("lead", { ...input, goal: "Ship the measured change",
    waypoints: [{ ...input.waypoints[0]!, doneWhen: `Check @fixture\u202E\n${addressed}` }] });
  const details = f.open("decision", { question: "Apply the fixture command?",
    target: { command: `printf @fixture\u0007\u202E\r\n${addressed}` },
    change: "Update the fixture", undo: "Restore the file", draft: { to: "Private inbox", body: `Draft @fixture\u202E\n${addressed}` } });
  f.k.store.put("ravenProgramPins", "active", { reply: { path: reply, hostId: "host", pin: { sha256: "a".repeat(64), mode: 0o700 }, replyFormat: "json" } });
  const sent = JSON.parse(await f.offer());
  expect(sent.asks.find((ask: { kind: string }) => ask.kind === "greenlight")).toMatchObject({
    plan: { version: plan.version, goal: "Ship the measured change", doneWhen: "Tests pass",
      waypoints: [{ title: "Build", detail: `Check @fixture\n> ${addressed}`, owner: "smith" }], party: [], checks: "One review" },
  });
  expect(sent.asks.find((ask: { question: string }) => ask.question === details.question)).toMatchObject({
    why: details.why,
    details: [{ label: "Command", text: `printf @fixture\n> ${addressed}`, format: "code" },
      { label: "Change", text: "Update the fixture" }, { label: "Undo", text: "Restore the file" },
      { label: "To", text: "Private inbox" }, { label: "Draft", text: `Draft @fixture\n> ${addressed}` }],
  });
});

it("invalidates the former Keeper's offer and applies a typed choice for the receiving quest", async () => {
  const f = await fixture(), r = f.runtime.ravens;
  registerTools(f.bb, f.runtime);
  const prior = f.open();
  r.ingest(source, { me: "human", cursor: "next", items: [{ id: "handoff-note", kind: "raven", by: "human", at: f.time(), link,
    line: "raven@tavern Review the proposal", links: [], ravenIds: [] }] });
  const note = f.k.store.all("ravens").find(item => item.id !== f.id)!;
  f.k.bind("elm", "keeper", "wren", "project");
  const quest = await seedQuest(f.k, "elm", "Lantern proposal", "Lantern");
  const ask: Ask = { ...prior, id: "receiving-ask", keeperThreadId: "elm", boardQuestId: quest.id };
  f.k.store.put("asks", ask.id, ask);
  f.k.store.put("ravenAskOffers", note.id, { source, nextHandle: 2, entries: [{ askId: prior.id, handle: 1, sentAt: f.time(), version: "old" }] });
  await f.harness.behavior.invokeAgentTool("tavern_raven", { action: "hand", ravenId: note.id, keeperThreadId: "elm", boardQuestId: quest.id, reason: "Owns the quest" }, { threadId: "lead" });
  expect(f.k.store.get("ravenAskOffers", note.id)).toMatchObject({ nextHandle: 2, entries: [] });
  await r.reply("elm", note.id, "Please choose.", signal);
  expect(f.command.mock.lastCall![1].text).toContain(`${note.id}.2`);
  await f.tell(`${note.id} approve`);
  await f.tell(`${note.id}.1 approve`);
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
  await f.tell(`${note.id}.2 approve`);
  expect(f.k.store.get("asks", ask.id)?.answer).toMatchObject({ by: "user", via: "raven", optionId: "approve" });
  expect(f.k.store.get("asks", prior.id)?.state).toBe("open");
});

it("refuses a queued answer after its raven is handed away and back to the same quest", async () => {
  const f = await fixture(), r = f.runtime.ravens;
  const first = f.open(), queued = f.open();
  f.k.bind("elm", "keeper", "wren", "project");
  await f.offer();
  const offers = f.k.store.get("ravenAskOffers", f.id)!.entries;
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  const answer = f.runtime.answerAsk.bind(f.runtime);
  const apply = vi.spyOn(f.runtime, "answerAsk").mockImplementationOnce(async (...args) => {
    await paused;
    return answer(...args);
  });

  f.advance(1);
  const ingest = r.ingest(source, { me: "human", cursor: "queued", items: [first, queued].map(ask => ({
    id: `choice-${ask.id}`, kind: "answer", by: "human", typed: true, at: f.time(), link, links: [], ravenIds: [f.id],
    line: `raven@tavern ${f.id}.${offers.find(offer => offer.askId === ask.id)!.handle} approve`,
  })) });
  try {
    expect(apply.mock.calls.map(([id]) => id)).toEqual([first.id]);
    r.hand("lead", f.id, "elm", "Check the note");
    expect(r.hand("elm", f.id, "lead", "Back to its quest", f.quest.id)).toMatchObject({ keeperThreadId: "lead", questId: f.quest.id, handoffs: 2 });
  } finally {
    release();
    await ingest;
  }

  expect(f.k.store.get("asks", first.id)?.state).toBe("answered");
  expect(f.k.store.get("asks", queued.id)?.state).toBe("open");
  expect(f.k.store.all("ravenAnswers")).toContainEqual(expect.objectContaining({ problem: "This raven is no longer open with that Keeper." }));
});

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

it("answers a guarded cluster card in one authenticated reply and never reuses it", async () => {
  const f = await fixture();
  const issue = vi.fn(async () => {});
  f.runtime.scopes = { clusterGuardArmed: async () => true, issueClusterGrant: issue, refreshMergeApprovals: vi.fn() } as never;
  const command = "kubectl --context demo --namespace tools apply -f lantern.yaml";
  const ask = f.k.ask("lead", { kind: "cluster-write", boardQuestId: f.quest.id, question: "Apply the fixture?", why: "It is out of date.",
    change: "Update fixture", undo: "Restore fixture", target: { command }, effect: { type: "decision" }, options, meanwhile: "Read the report.", holds: [] });
  expect(await f.offer()).toContain("run-now: Run it now");
  await f.tell(`${f.id}.1 Run it now`);
  expect(f.k.store.get("asks", ask.id)?.answer).toMatchObject({ optionId: "run-now", by: "user", via: "raven" });
  await f.tell(`${f.id}.1 Run it now`);
  expect(issue).toHaveBeenCalledTimes(1);
});
