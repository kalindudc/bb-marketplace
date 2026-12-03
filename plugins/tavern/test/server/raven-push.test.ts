// @vitest-environment node
import { expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../src/shared/settings";
import { rpcContract } from "../../src/shared/contract";
import { makeThreadResponse } from "./host";
import { setup } from "./runtime-fixture";
import { planInput, seedQuest } from "./support";

const source = "/trusted/read", reply = "/trusted/reply", link = "https://chat.example/notes/42";
const signal = new AbortController().signal;
const parent = "https://chat.example/archives/DTEST/p1900000000000001";
const otherParent = "https://chat.example/archives/DTEST/p1900000000000002";

async function fixture(initial: "raven-quests" | "off" = "raven-quests", sourceThread?: string, pushHoldSeconds = 0, typed = !!sourceThread) {
  const f = setup(), r = f.runtime.ravens;
  let mode = initial, paused = false, seq = 0;
  let limits = { ...DEFAULT_SETTINGS.limits.ravens, pushHoldSeconds };
  f.k.settings = () => ({ ...DEFAULT_SETTINGS, limits: { ...DEFAULT_SETTINGS.limits, ravens: limits }, tavern: { ...DEFAULT_SETTINGS.tavern, paused },
    ravens: { ...DEFAULT_SETTINGS.ravens, home: "lead", source, reply, pushAsks: mode } });
  f.runtime.config = () => f.k.settings();
  f.k.store.put("ravenProgramPins", "active", { reply: { path: reply, hostId: "host",
    pin: { sha256: "a".repeat(64), mode: 0o700 }, replyFormat: "json" } });
  const command = vi.spyOn(r as unknown as { command: (path: string, op: { kind: string; text: string; threadLink?: string }) => Promise<unknown> }, "command")
    .mockImplementation(async (_path, op) => ({ read: op.kind === "read" ? { me: "human", cursor: "next", items: [] } : null }));
  const quest = await seedQuest(f.k, "lead", "Test the raven greenlight flow", "Raven test");
  const intake = () => {
    const n = ++seq;
    f.advance(1);
    r.ingest(source, { me: "human", cursor: String(n), items: [{ id: `initial-${n}`, kind: "raven", by: "human", at: f.time(), link,
      line: typed ? "raven@tavern Check the draft" : null, typed,
      ...(sourceThread && { replyThread: sourceThread }), links: [], ravenIds: [] }] });
    return f.k.store.all("ravens").at(-1)!.id;
  };
  const id = intake();
  await r.takeUp("lead", id, { boardQuestId: quest.id });
  const messages = () => command.mock.calls.filter(([, op]) => op.kind === "reply").map(([, op]) => JSON.parse(op.text));
  const tell = (line: string, handles?: number[], replyThread?: string) => {
    const n = ++seq;
    f.advance(1);
    return r.ingest(source, { me: "human", cursor: String(n), items: [{ id: `typed-${n}`, kind: "answer", by: "human", typed: true, at: f.time(), link,
      line: `raven@tavern ${line}`, links: [], ravenIds: [id], ...(handles && { ravenAskHandles: handles }), ...(replyThread && { replyThread }) }] });
  };
  const ask = (question: string) => f.k.ask("lead", { boardQuestId: quest.id, kind: "decision", effect: { type: "decision" },
    question, why: "Pick a direction.", options: [{ id: "approve", label: "Approve", detail: "Use the new note.", recommended: true },
      { id: "hold", label: "Hold", detail: "Leave it alone.", recommended: false }], meanwhile: "Keep working.", holds: [] });
  return { ...f, r, id, quest, command, messages, tell, ask, intake,
    setMode: (next: typeof mode) => { mode = next; }, pause: (next: boolean) => { paused = next; },
    limit: (patch: Partial<typeof limits>) => { limits = { ...limits, ...patch }; } };
}

it("holds a new greenlight until the Keeper reply lists it exactly once", async () => {
  const f = await fixture("raven-quests", parent, 90);
  f.k.plan("lead", planInput(f.quest.id));
  await f.r.poll(signal);
  expect(f.messages()).toEqual([]);
  expect(f.k.store.all("ravenAskPushes")).toHaveLength(1);
  await f.r.reply("lead", f.id, "Here is the greenlight request.", signal);
  await vi.waitFor(() => expect(f.k.store.all("ravenAskPushes")).toHaveLength(0));
  expect(f.messages()).toMatchObject([{ ravenId: f.id, asks: [{ handle: 1, kind: "greenlight" }] }]);
  expect(f.command.mock.calls.filter(([, op]) => op.kind === "reply").map(([, op]) => op.threadLink)).toEqual([parent]);
});

it("sends the held push at its deadline even if the Keeper remains busy and the reader is not polling", async () => {
  const f = await fixture("raven-quests", parent, 2);
  await f.r.reply("lead", f.id, "I have the note.", signal);
  f.k.activity("lead", "working");
  vi.useFakeTimers();
  try {
    const ask = f.ask("Can the Keeper send later?");
    await vi.advanceTimersByTimeAsync(1_999);
    f.advance(1_999);
    expect(f.messages()).toHaveLength(1);
    expect(f.k.store.all("ravenAskPushes")).toHaveLength(1);
    f.advance(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.messages()[1]).toMatchObject({ push: "new", asks: [{ question: ask.question }] });
  } finally { vi.useRealTimers(); }
});

it("sends a new push as soon as a busy Keeper with an earlier reply goes idle", async () => {
  const f = await fixture("raven-quests", parent, 90);
  await f.r.reply("lead", f.id, "I have the note.", signal);
  f.runtime.updateThread(makeThreadResponse({ id: "lead", status: "active", updatedAt: f.time() }));
  const ask = f.ask("Send this when the Keeper is idle?");
  await f.r.poll(signal);
  expect(f.messages()).toHaveLength(1);
  f.runtime.updateThread(makeThreadResponse({ id: "lead", status: "idle", updatedAt: f.time() }));
  expect(f.messages()[1]).toMatchObject({ push: "new", asks: [{ question: ask.question }] });
});

it("does not hold edits, withdrawals or confirmations while the Keeper is busy", async () => {
  const f = await fixture("raven-quests", parent, 90);
  const first = f.ask("May I revise this?");
  const second = f.ask("May I withdraw this?");
  const third = f.ask("May I answer this?");
  await f.r.reply("lead", f.id, "Here are the asks.", signal);
  f.k.activity("lead", "working");
  f.k.store.put("asks", first.id, { ...first, question: "May I use the revised answer?" });
  f.k.withdrawAsk(second.id, "plan-superseded");
  await f.tell(`approve ${f.id}.3`, [1, 2, 3], parent);
  await vi.waitFor(() => expect(f.messages().slice(1)).toMatchObject([
    { push: "updated", asks: [{ question: "May I use the revised answer?" }] },
    { push: "updated", body: expect.stringContaining("Withdrawn") },
    { push: "updated", body: "Answer recorded." },
  ]));
});

it("holds a new push behind an in-flight Keeper reply, then deduplicates it", async () => {
  const f = await fixture("raven-quests", parent, 90);
  f.k.plan("lead", planInput(f.quest.id));
  let finish!: () => void;
  f.command.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ read: null }); }));
  const sent = f.r.reply("lead", f.id, "Here is the greenlight request.", signal);
  await f.r.poll(signal);
  expect(f.messages()).toHaveLength(1);
  expect(f.k.store.all("ravenAskPushes")).toHaveLength(1);
  finish();
  await sent;
  await vi.waitFor(() => expect(f.k.store.all("ravenAskPushes")).toHaveLength(0));
  expect(f.messages()).toHaveLength(1);
});

it("cancels a held deadline on Stop all and resumes only after Stop all is cleared", async () => {
  const f = await fixture("raven-quests", parent, 2);
  vi.useFakeTimers();
  try {
    f.ask("Should Stop all hold this?");
    await vi.advanceTimersByTimeAsync(0);
    expect(f.k.store.all("ravenAskPushes")).toHaveLength(1);
    await f.runtime.stopAll.stop({ kind: "user" });
    f.advance(2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f.messages()).toEqual([]);
    f.runtime.stopAll.resume();
    await f.r.poll(signal);
    expect(f.messages()).toMatchObject([{ push: "new" }]);
  } finally { vi.useRealTimers(); }
});

it("keeps typed-raven pushes and confirmations in the source thread, unless replyTo names another thread", async () => {
  const f = await fixture("raven-quests", parent);
  const ask = f.ask("Use the first note?");
  await vi.waitFor(() => expect(f.messages()).toHaveLength(1));
  expect(f.command.mock.lastCall?.[1].threadLink).toBe(parent);
  await f.tell("approve", [1], parent);
  expect(f.k.store.get("asks", ask.id)?.answer?.optionId).toBe("approve");
  await vi.waitFor(() => expect(f.messages()[1]).toMatchObject({ body: "Answer recorded." }));
  expect(f.command.mock.lastCall?.[1].threadLink).toBe(parent);
  await f.tell("Please explain something else", undefined, otherParent);
  const context = f.k.store.all("ravenAnswers").at(-1)!;
  await f.r.reply("lead", f.id, "Here is the default reply.", signal);
  expect(f.command.mock.lastCall?.[1].threadLink).toBe(parent);
  await f.r.reply("lead", f.id, "Here is the targeted reply.", signal, context.id);
  expect(f.command.mock.lastCall?.[1].threadLink).toBe(otherParent);
});

it("sends reaction raven replies and pushes at the top level even when the input names a reply thread", async () => {
  const f = await fixture("raven-quests", parent, 0, false);
  await f.r.reply("lead", f.id, "I have the note.", signal);
  const ask = f.ask("Use the first note?");
  await vi.waitFor(() => expect(f.messages()[1]).toMatchObject({ push: "new", asks: [{ question: ask.question }] }));
  expect(f.command.mock.calls.filter(([, op]) => op.kind === "reply").map(([, op]) => op.threadLink)).toEqual([undefined, undefined]);
});

it("pushes a later close-early ask and applies the thread reply 'approved, close early'", async () => {
  const f = await fixture("off");
  f.k.plan("lead", planInput(f.quest.id));
  const [greenlight] = f.k.store.openAsks("lead", f.quest.id);
  await f.r.reply("lead", f.id, "Here is the greenlight request.", signal);
  expect(f.messages()[0].asks).toMatchObject([{ handle: 1, kind: "greenlight" }]);
  await f.runtime.answerAsk(greenlight!.id, "approve", null, "chat", true);
  f.setMode("raven-quests");
  const { askId } = await f.runtime.proposeWrap("lead", f.quest.id, "Finished the test.", "No work is needed.");
  await vi.waitFor(() => expect(f.messages()[1]).toMatchObject({ ravenId: f.id, push: "new", body: `New ask on ${f.quest.title}`,
    asks: [{ handle: 2, kind: "conclude", options: [{ id: "close-early" }, { id: "hold" }] }] }));
  await f.tell("no, close early", [2]);
  expect(f.k.store.get("asks", askId!)?.state).toBe("open");
  expect(f.k.store.all("ravenAnswers").at(-1)?.choiceHint).toBe(true);
  await f.r.reply("lead", f.id, "Please choose one option.", signal);
  expect(f.messages()[2].notices.notApplied).toContain(`${f.id}.2 close-early`);
  await f.tell("approved, close early", [2]);
  expect(f.k.store.get("asks", askId!)?.answer).toMatchObject({ by: "user", via: "raven", optionId: "close-early" });
  expect(f.k.quest(f.quest.id).phase).toBe("done");
  await vi.waitFor(() => expect(f.messages()[3].notices.feedback.join(" ")).toMatch(/Close early.*close early\?/));
});

it("refuses an ambiguous or negated reply without consuming either offer", async () => {
  const f = await fixture();
  const first = f.ask("Use the first note?"), second = f.ask("Use the second note?");
  await vi.waitFor(() => expect(f.messages()).toHaveLength(2));
  await f.tell("please approve");
  await f.tell(`${f.id}.2 do not approve`);
  await f.tell(`${f.id}.2 I wouldn’t approve this`);
  await f.tell(`${f.id}.2 Could you approve this`);
  expect(f.k.store.get("asks", first.id)?.state).toBe("open");
  expect(f.k.store.get("asks", second.id)?.state).toBe("open");
  await f.tell("I am approving the second note", [2]);
  expect(f.k.store.get("asks", second.id)?.state).toBe("open");
  await f.r.reply("lead", f.id, "Please choose one option.", signal);
  const hint = f.messages()[2].notices.notApplied;
  expect(hint).toContain(`${f.id}.1 approve`);
  expect(hint).toContain(`${f.id}.2 approve`);
  await f.tell("please approve", [2]);
  expect(f.k.store.get("asks", second.id)?.answer?.optionId).toBe("approve");
});

it.each([
  "approve but swap step 2 for step 3",
  "approve after dropping the research waypoint",
  "approve once the research waypoint is removed",
  "approve, removing step 3",
  "approve, but I'd like step 2 changed",
  "approve, though step 2 needs a rewrite",
  "approve with fewer waypoints",
  "approve, use the staging cluster instead",
  "approve\nSwap step 2 for step 3",
])("keeps %j as context with the exact next choice", async line => {
  const f = await fixture();
  f.k.plan("lead", planInput(f.quest.id));
  await vi.waitFor(() => expect(f.messages()).toHaveLength(1));
  await f.tell(`${f.id}.1 ${line}`, [1], parent);
  expect(f.k.quest(f.quest.id).greenlitVersion).toBeNull();
  const [context] = f.k.store.all("ravenAnswers");
  expect(context?.applied).toBeUndefined();
  expect(context?.contextDeliveredAt).toBeDefined();
  await f.r.reply("lead", f.id, "The plan is unchanged.", signal, context!.id);
  expect(f.messages()[1].notices.notApplied).toContain(`raven@tavern ${f.id}.1 approve`);
  await f.tell("looks good, approve", [1], parent);
  expect(f.k.quest(f.quest.id).greenlitVersion).toBe(1);
});

it("reports withdrawn and already-answered offers, and never retargets a withdrawn thread", async () => {
  const f = await fixture();
  const first = f.ask("Use the first note?"), second = f.ask("Use the second note?");
  await vi.waitFor(() => expect(f.messages()).toHaveLength(2));
  f.k.withdrawAsk(first.id, "plan-superseded");
  await vi.waitFor(() => expect(f.messages()[2]).toMatchObject({ push: "updated", body: expect.stringContaining("Withdrawn"), asks: [] }));
  await f.tell(`${f.id}.1 approve`);
  await f.tell("approved", [1]);
  expect(f.k.store.get("asks", first.id)?.state).toBe("withdrawn");
  expect(f.k.store.get("asks", second.id)?.state).toBe("open");
  await f.runtime.answerAsk(second.id, "hold", null, "chat", true);
  await vi.waitFor(() => expect(f.messages()[3]).toMatchObject({ push: "updated", body: expect.stringContaining("Answered in Tavern"), asks: [] }));
});

it("sends a changed offer with a new handle and refuses the old wording", async () => {
  const f = await fixture();
  const ask = f.ask("Use the first note?");
  await vi.waitFor(() => expect(f.messages()).toHaveLength(1));
  f.k.store.put("asks", ask.id, { ...ask, question: "Use the corrected note?" });
  await vi.waitFor(() => expect(f.messages()[1]).toMatchObject({ push: "updated", body: expect.stringContaining("Updated ask"),
    asks: [{ handle: 2, question: "Use the corrected note?" }] }));
  await f.tell("approved", [1]);
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
  await f.tell("approving", [2]);
  expect(f.k.store.get("asks", ask.id)?.answer?.optionId).toBe("approve");
});

it("keeps a question as context, replies to its exact anchor, and then accepts a later approval", async () => {
  const f = await fixture();
  const ask = f.ask("Use the first note?");
  await vi.waitFor(() => expect(f.messages()).toHaveLength(1));
  await f.tell("Tell me more about step 2", [1], parent);
  await f.tell("What would this change?", [1], otherParent);
  const [first, second] = f.k.store.all("ravenAnswers");
  expect(first).toMatchObject({ line: "Tell me more about step 2", choiceHint: true, replyThread: { url: parent } });
  expect(second).toMatchObject({ choiceHint: true, replyThread: { url: otherParent } });
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
  expect(f.k.store.all("ravenAnswers").some(answer => answer.applied)).toBe(false);
  await expect(f.r.reply("lead", f.id, "Wrong route.", signal, "unknown-answer")).rejects.toThrow(/Choose a replyTo from this raven and source/);
  await f.r.reply("lead", f.id, "Step 2 only updates a fixture.", signal, first!.id);
  expect(f.command.mock.lastCall?.[1]).toMatchObject({ threadLink: parent });
  expect(f.k.store.get("ravenAnswers", second!.id)?.notifiedAt).toBeUndefined();
  await f.tell("approve", [1], parent);
  expect(f.k.store.get("asks", ask.id)?.answer?.optionId).toBe("approve");
  await vi.waitFor(() => expect(f.command.mock.lastCall?.[1].threadLink).toBe(parent));
});

it("keeps mixed approval and change requests open and offers a revised card in the same thread", async () => {
  const f = await fixture();
  const ask = f.ask("Use the first note?");
  await vi.waitFor(() => expect(f.messages()).toHaveLength(1));
  await f.tell("Drop the research waypoint", [1], parent);
  await f.tell("Approved; drop the research waypoint", [1], parent);
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
  const context = f.k.store.all("ravenAnswers");
  expect(context).toHaveLength(2);
  expect(context.every(answer => answer.choiceHint && answer.contextDeliveredAt !== undefined)).toBe(true);
  expect(context.some(answer => answer.applied)).toBe(false);
  f.k.store.put("asks", ask.id, { ...ask, question: "Use the revised note without research?" });
  await vi.waitFor(() => expect(f.messages()[1]).toMatchObject({ push: "updated", asks: [{ handle: 2, question: "Use the revised note without research?" }],
    notices: { notApplied: expect.stringContaining(`raven@tavern ${f.id}.2 approve`) } }));
  expect(f.messages()[1].notices.notApplied).not.toContain(`${f.id}.1 approve`);
  expect(f.command.mock.lastCall?.[1].threadLink).toBe(parent);
  expect(f.messages()[1].body).toContain(`Replaces ${f.id}.1`);
  await f.tell(`approve ${f.id}.1`, [1, 2], parent);
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
  await f.tell("approve", [1, 2], parent);
  expect(f.k.store.get("asks", ask.id)?.answer?.optionId).toBe("approve");
});

it("replaces a real greenlight in the source thread after the Keeper removes a waypoint", async () => {
  const f = await fixture();
  const plan = planInput(f.quest.id);
  f.k.plan("lead", { ...plan, waypoints: [...plan.waypoints, { ...plan.waypoints[0]!, id: "w2", title: "Research", optional: true }] });
  const [original] = f.k.store.openAsks("lead", f.quest.id);
  await vi.waitFor(() => expect(f.messages()[0]).toMatchObject({ asks: [{ handle: 1, plan: { version: 1, waypoints: [{ title: "Build" }, { title: "Research" }] } }] }));
  await f.tell("Delete the research waypoint", [1], parent);
  expect(f.k.store.get("asks", original!.id)?.state).toBe("open");
  f.k.plan("lead", { ...plan, changeNote: "Removed research" });
  await vi.waitFor(() => expect(f.messages().slice(1)).toMatchObject([
    { push: "updated", body: expect.stringContaining(`Replaced (${f.id}.1)`), asks: [] },
    { push: "new", asks: [{ handle: 2, plan: { version: 2, waypoints: [{ title: "Build" }] } }] },
  ]));
  const updates = f.command.mock.calls.filter(([, op]) => op.kind === "reply").slice(1);
  expect(updates.map(([, op]) => op.threadLink)).toEqual([parent, parent]);
  await f.tell(`approve ${f.id}.1`, [1, 2], parent);
  expect(f.k.quest(f.quest.id).greenlitVersion).toBeNull();
  await f.tell("approve", [1, 2], parent);
  expect(f.k.quest(f.quest.id).greenlitVersion).toBe(2);
});

it("accepts a still-open older card by its suffix number after a newer offer", async () => {
  const f = await fixture();
  const older = f.ask("Use the old note?");
  await vi.waitFor(() => expect(f.messages()).toHaveLength(1));
  const newer = f.ask("Use the next note?");
  await vi.waitFor(() => expect(f.messages()).toHaveLength(2));
  await f.tell(`approve ${f.id}.1`, [1, 2], parent);
  expect(f.k.store.get("asks", older.id)?.answer?.optionId).toBe("approve");
  expect(f.k.store.get("asks", newer.id)?.state).toBe("open");
});

it("uses the most recent accepted raven, never the newer unaccepted one", async () => {
  const f = await fixture();
  f.k.plan("lead", planInput(f.quest.id));
  await vi.waitFor(() => expect(f.messages()).toHaveLength(1));
  const accepted = f.intake();
  await f.r.takeUp("lead", accepted, { boardQuestId: f.quest.id });
  f.intake();
  const ask = f.ask("Use the newest raven?");
  await vi.waitFor(() => expect(f.messages()[1]).toMatchObject({ ravenId: accepted, asks: [{ question: ask.question }] }));
});

it.each(["off", "paused", "stopped"] as const)("does not send a push while %s", async mode => {
  const f = await fixture(mode === "off" ? "off" : "raven-quests");
  if (mode === "paused") f.pause(true);
  const ask = f.ask("Should this wait?");
  if (mode === "stopped") await f.runtime.stopAll.stop({ kind: "user" });
  await f.r.poll(signal);
  expect(f.messages()).toHaveLength(0);
  if (mode === "off") return;
  if (mode === "stopped") f.runtime.stopAll.resume();
  else f.pause(false);
  await f.r.poll(signal);
  await vi.waitFor(() => expect(f.messages()[0]).toMatchObject({ asks: [{ question: ask.question }] }));
});

it("clears paused pushes when the user turns them off and does not replay them on re-enable", async () => {
  const f = await fixture();
  f.pause(true);
  f.runtime.settingsChanged();
  f.ask("Discard this queued push?");
  expect(f.k.store.all("ravenAskPushes")).toHaveLength(1);
  f.setMode("off");
  f.runtime.settingsChanged();
  expect(f.k.store.all("ravenAskPushes")).toHaveLength(0);
  f.setMode("raven-quests");
  f.pause(false);
  f.runtime.settingsChanged();
  await f.r.poll(signal);
  expect(f.messages()).toHaveLength(0);
});

it("keeps per-raven push attempts separate from Keeper replies and counts the answer confirmation", async () => {
  const f = await fixture();
  f.limit({ repliesPerRaven: 1, keeperRepliesPerHour: 1, pushesPerRavenPerHour: 2 });
  await f.r.reply("lead", f.id, "Manual reply before pushes.", signal);
  f.ask("Use the first note?");
  await vi.waitFor(() => expect(f.messages()).toHaveLength(2));
  await f.tell("approve", [1], parent);
  await vi.waitFor(() => expect(f.messages()[2]).toMatchObject({ body: "Answer recorded.", push: "updated" }));
  f.ask("May I send another?");
  await vi.waitFor(() => expect(f.k.store.get("ravens", f.id)).toMatchObject({ pushError: expect.stringContaining("pushesPerRavenPerHour") }));
  expect(f.messages()).toHaveLength(3);
  f.advance(3_600_001);
  f.ask("Now can I push again?");
  await vi.waitFor(() => expect(f.messages()[3]).toMatchObject({ push: "new" }));
  expect(f.k.store.get("ravens", f.id)?.pushError).toBeUndefined();
});

it("counts failed pushes against the Keeper's hourly push quota without spending their reply quota", async () => {
  const f = await fixture();
  f.limit({ keeperPushesPerHour: 1, keeperRepliesPerHour: 1 });
  f.command.mockRejectedValueOnce(new Error("Delivery failed"));
  f.k.plan("lead", planInput(f.quest.id));
  await vi.waitFor(() => expect(f.k.store.get("ravens", f.id)?.pushError).toBe("Delivery failed"));
  const second = f.intake();
  await f.r.takeUp("lead", second, { boardQuestId: f.quest.id });
  f.ask("Could a different raven push?");
  await vi.waitFor(() => expect(f.k.store.get("ravens", second)?.pushError).toContain("keeperPushesPerHour"));
  await expect(f.r.reply("lead", second, "Keeper reply after two refused pushes.", signal)).resolves.toMatchObject({ sent: true });
});

it("records a refused push on its raven card without offering its handle", async () => {
  const f = await fixture();
  f.command.mockRejectedValueOnce(new Error("Send refused"));
  const ask = f.ask("Can the adapter send?");
  await vi.waitFor(() => expect(f.r.facts().replyError).toBe("Send refused"));
  expect(rpcContract.raven.output.parse(f.k.store.get("ravens", f.id))).toMatchObject({ pushError: "Send refused" });
  await f.tell(`${f.id}.1 approve`);
  expect(f.k.store.get("asks", ask.id)?.state).toBe("open");
  expect(f.k.store.get("ravenAskOffers", f.id)).toBeFalsy();
});
