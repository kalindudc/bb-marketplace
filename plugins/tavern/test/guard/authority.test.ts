import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import tavernGuard, { type ToolCallHook } from "../../adapters/pi/extension.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { writeGuardPolicy } from "../../src/guard/policy-file.ts";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { TAVERN_LAB } from "../../src/plugin-id.ts";
import { createAsks } from "../../src/server/asks.ts";
import { registerAskRpc } from "../../src/server/rpc.ts";
import { countOpenAsks } from "../../src/store/ledger.ts";
import { authorityHandlers, authorityRpc } from "../../src/server/authority-rpc.ts";
import { createDispatchHandler } from "../../src/server/dispatch.ts";
import { createAuthority } from "../../src/server/guard/route.ts";
import { openDatabase } from "../../src/store/db.ts";
import { createQuest, readHome } from "../../src/store/quests.ts";
import { replaceKeeper } from "../../src/store/slots.ts";
import { scratchRepo } from "../fixtures/scratch.ts";

const worker = "thr_worker", keeper = "thr_keeper", home = "thr_home";
const body = "The tests pass on the new head.";
const draft = `Here's the proposed comment for PR 123:\n\n${body}`;
const request = "post this comment on PR 123 and re-request review from teammate";
const comment = `gh pr comment 123 --body '${body}'`;
const review = "gh pr edit 123 --add-reviewer teammate";
const production = "kubectl --context production-east apply -f x.yaml";
let fixture: ReturnType<typeof setup>;

function setup() {
  const root = mkdtempSync(join(tmpdir(), "tavern-authority-"));
  const repo = scratchRepo(root), dataDir = join(root, "tavern");
  writeGuardPolicy(dataDir, defaultSettings());
  const host = createFakePluginHost();
  const db = openDatabase(host.bb.storage);
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  const quest = createQuest(db, { kind: "quest", shortName: "work", title: "Work", mandate: "Check", keeper: { name: "Keeper", threadId: keeper } }, now);
  createQuest(db, { kind: "home", shortName: "home", title: "Home", mandate: "Check", keeper: { name: "Home", threadId: home } }, now);
  db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES (?, ?, 'smith', 'Worker', 'test', 'active')").run(worker, quest.questId);
  let alwaysAsk = "production, credential";
  const opened = vi.fn(), warn = vi.fn();
  const authority = createAuthority({ db, dataDir, identity: TAVERN_LAB, alwaysAsk: () => alwaysAsk, changed: () => {}, opened, warn });
  let shown = draft;
  const dispatch = createDispatchHandler(db, () => shown, Date.now, (error) => { throw error; }, undefined, authority.reply);
  function tell(threadId: string, id: string, text: string, senderThreadId: string | null = null, at = Date.now()) {
    const row = makeQueueEntry({ id, threadId, initiator: senderThreadId ? "agent" : "user", senderThreadId,
      origin: null, originPluginId: null, createdAt: at, content: [{ type: "text", text, mentions: [] }] });
    return dispatch(makeMessageDispatchHookContext({ thread: makeThreadResponse({ id: threadId }), queuedMessages: [row] }));
  }
  function call(actor: string, command: string) {
    const dir = grantDirectory(dataDir, actor);
    let hook: ToolCallHook | undefined;
    const env = { ...repo.env, BB_THREAD_ID: actor, TAVERN_LAB_GUARD: dir };
    tavernGuard({ on: (name, cb) => { if (name === "tool_call") hook = cb as ToolCallHook; } }, TAVERN_LAB, env);
    const output = hook!({ toolName: "bash", input: { command } }, { cwd: repo.cwd });
    const record = readGuardRecords(dir).at(-1)!;
    if (output instanceof Promise) throw new Error("This fixture does not configure the work guard RPC.");
    if (output) expect(output.reason).toBe(`Tavern held ${record.match.kind}: call lab_grant with digest ${record.match.act.digest}.` +
      (record.match.kind === "production" ? " If this is your own Keeper act, include review {change, why, undo} for the user’s card." : ""));
    return { output, record, run: () => execFileSync(record.match.shell!.argv[0], record.match.shell!.argv.slice(1), { cwd: repo.cwd, env }) };
  }
  function hold(actor: string, command: string, messageId?: string) {
    const { record, output } = call(actor, command);
    expect(output?.block).toBe(true);
    return authority.request(actor, record.match.act.digest, messageId);
  }
  return { root, repo, host, db, dataDir, quest, authority, tell, call, hold, now, opened, warn,
    show: (text: string) => { shown = text; },
    setList: (list: string) => { alwaysAsk = list; },
  };
}
beforeEach(() => { fixture = setup(); });
afterEach(async () => {
  await fixture.host.harness.lifecycle.dispose();
  rmSync(fixture.root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it("queues inline consent for a stable receipt without queuing ordinary text", () => {
  const { db, authority, now } = fixture;
  const dispatch = createDispatchHandler(db, () => draft, Date.now, (error) => { throw error; }, undefined, authority.reply);
  const send = (text: string) => dispatch(makeMessageDispatchHookContext({
    thread: makeThreadResponse({ id: keeper }), origin: null, senderThreadId: null,
    initiator: "user", originPluginId: null, input: { blocks: [{ type: "text", text, mentions: [] }], text },
  }));
  expect(send("Ordinary work")).toEqual({ action: "proceed" });
  expect(send("yes")).toEqual({ action: "proceed" });
  expect(send(request)).toMatchObject({ action: "wait", sendAt: now });
  fixture.tell(keeper, "consent", request);
  vi.mocked(Date.now).mockReturnValue(now + 1);
  expect(send("Don't post the comment after all")).toEqual({ action: "proceed" });
  expect(fixture.hold(keeper, comment).state).toBe("waiting");
  fixture.hold(worker, production);
  expect(send("yes")).toMatchObject({ action: "wait", sendAt: now + 1 });
});

it("posts the shown comment and re-requests review once per act without a card or another prompt", () => {
  const { tell, hold, call, repo, authority } = fixture;
  tell(keeper, "typed-request", request);
  for (const command of [comment, review]) {
    expect(hold(keeper, command, "typed-request").state).toBe("approved");
    const attempt = call(keeper, command);
    expect(attempt.output).toBeUndefined();
    attempt.run();
    expect(hold(keeper, command, "typed-request").state).toBe("waiting");
  }
  expect(authority.card(keeper)).toBeNull();
  const log = readFileSync(repo.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(log.map(({ program, argv }) => [program, argv])).toEqual([
    ["gh", ["pr", "comment", "123", "--body", body]], ["gh", ["pr", "edit", "123", "--add-reviewer", "teammate"]],
  ]);
});

it.each([
  ["scoped tell", request, "thr_sender", comment],
  ["wrong PR", request.replace("123", "124"), null, comment],
  ["changed text", request, null, comment.replace("pass", "failed")],
  ["wrong operation", "re-request review on PR 123", null, comment],
  ["shell expansion", request, null, `gh pr comment 123 --body \"${body} $(printf changed)\"`],
  ["compound send", request, null, `${comment} && ${review}`],
] as const)("routes %s instead of granting", (_name, message, sender, command) => {
  const { tell, hold, repo, db, authority } = fixture;
  tell(keeper, "request", message, sender);
  const held = hold(keeper, command, "request");
  expect(held).toMatchObject({ state: "waiting", next: expect.stringContaining(home) });
  expect(db.prepare("SELECT kind, payload FROM outbox").all()).toEqual([
    { kind: "held-act", payload: expect.stringContaining(held.id) },
  ]);
  expect(authority.card(keeper)).toBeNull();
  expect(existsSync(repo.log)).toBe(false);
});

it("does not bind a send to just one paragraph of the shown draft", () => {
  const { show, tell, hold } = fixture;
  show(`${draft}\n\nOne more review is needed.`);
  tell(keeper, "request", request);
  expect(hold(keeper, comment, "request").state).toBe("waiting");
});

it("matches named merges and credential reads, including listed credentials, for one use", () => {
  const { tell, hold, call } = fixture;
  tell(keeper, "merge", "Merge PR 123");
  expect(hold(keeper, "gh pr merge 123", "merge").state).toBe("approved");
  expect(call(keeper, "gh pr merge 124").output?.block).toBe(true);
  expect(call(keeper, "gh pr merge 123").output).toBeUndefined();
  tell(keeper, "read", "Read ~/.ssh/id_example");
  expect(hold(keeper, "cat ~/.ssh/id_example", "read").state).toBe("approved");
  expect(call(keeper, "cat ~/.ssh/id_example").output).toBeUndefined();
});

it.each([
  ["gh pr merge 123 --squash --admin", "merge PR 123"],
  ["gh pr merge 123 --auto", "merge PR 123"],
  ["gh pr merge 123 --match-head-commit abcd", "merge PR 123"],
  ["timeout 3 gh pr merge 123", "merge PR 123"],
  ["gh pr merge 123", "merge PR 123.\\n\\nOnly if CI passes."],
  ["gh pr edit 123 --add-reviewer review", "request review on PR 123 from bob"],
  ...["once CI is green", "if the review passes", "later today, not now", "after the release", "tomorrow",
    "unless CI fails", "when the reviewer replies", "but wait"].map((suffix) => ["gh pr merge 123 --squash", `merge PR 123 ${suffix}`]),
  ["gh pr edit 123 --add-reviewer mallory", "re-request review on PR 123 from bob"],
  ["gh pr edit 123 --add-reviewer mallory,bob", "re-request review on PR 123 from bob"],
  ["gh pr edit 123 --add-reviewer mallory --add-reviewer=bob", "re-request review on PR 123 from bob"],
])("does not bind %s to %s", (command, message) => {
  const { tell, hold } = fixture;
  tell(keeper, "typed-request", message);
  expect(hold(keeper, command, "typed-request").state).toBe("waiting");
});

it("binds a plain merge and a request that names every reviewer", () => {
  const { hold, tell } = fixture;
  tell(keeper, "merge", "merge PR 123");
  expect(hold(keeper, "gh pr merge 123 --squash --delete-branch", "merge").state).toBe("approved");
  tell(keeper, "review", "re-request review on PR 123 from @bob and @mallory");
  expect(hold(keeper, "gh pr edit 123 --add-reviewer=mallory,bob", "review").state).toBe("approved");
});

it("does not reuse an old typed message", () => {
  const { tell, hold, now } = fixture;
  tell(keeper, "old", request);
  vi.mocked(Date.now).mockReturnValue(now + 24 * 60 * 60 * 1000);
  expect(hold(keeper, comment, "old").state).toBe("waiting");
});

it("allows a Keeper's exact citation for its worker even when that kind is on the user's list", () => {
  const { tell, hold, setList, authority, call } = fixture;
  setList("send, production, credential");
  tell(keeper, "typed-request", request);
  const held = hold(worker, comment);
  expect(authority.card(keeper)?.id).toBe(held.id);
  expect(authority.decide(keeper, held.id, "approve", undefined, "typed-request").state).toBe("approved");
  expect(authority.card(keeper)).toBeNull();
  expect(call(worker, comment).output).toBeUndefined();
});

it("checks a quest Keeper’s holds at home without letting either Keeper approve itself", () => {
  const { authority, db, hold, call } = fixture;
  const homeId = readHome(db)!.questId;
  const merge = "gh pr merge 123";
  for (const command of [comment, merge]) {
    const held = hold(keeper, command);
    expect(held.next).toContain(home);
    expect(() => authority.decide(keeper, held.id, "approve", "No")).toThrow(/assigned approver/);
    const approved = authority.decide(home, held.id, "approve", "Checked exact fixture target");
    expect(approved.state).toBe("approved");
    expect(approved.next).toContain(command);
    expect(approved.next).toContain(fixture.repo.cwd);
    const { invocation } = JSON.parse(authority.inspect(keeper, held.id));
    expect(invocation).toEqual({ toolName: "bash", cwd: fixture.repo.cwd, input: { command } });
    expect(call(keeper, invocation.input.command).output).toBeUndefined();
    expect(call(keeper, invocation.input.command).output?.block).toBe(true);
  }
  expect(hold(keeper, "gh auth token").next).toContain("user");
  expect(hold(keeper, production).next).toContain("user");
  expect(hold(home, comment).next).toContain("user");
  const child = "thr_home_child";
  db.prepare("INSERT INTO guard_descendants (thread_id, quest_id, root_thread_id) VALUES (?, ?, ?)").run(child, homeId, home);
  const pending = hold(child, merge);
  expect(pending.next).toContain(home);
  expect(() => authority.decide(child, pending.id, "approve", "No")).toThrow(/assigned approver/);
  expect(authority.decide(home, pending.id, "approve", "Checked the child’s exact act").state).toBe("approved");
  replaceKeeper(db, homeId, 1, "thr_newhome", "Context spent", Date.now());
  expect(call(child, merge).output?.block).toBe(true);
});

it("routes one level up, refuses self and unrelated approval, and escalates one level at a time", () => {
  const { hold, authority } = fixture;
  const held = hold(worker, comment);
  expect(held.next).toContain(keeper);
  expect(() => authority.decide(worker, held.id, "approve", "looks safe")).toThrow();
  expect(() => authority.decide(home, held.id, "approve", "looks safe")).toThrow();
  expect(authority.decide(keeper, held.id, "escalate", "Check the target first").next).toContain(home);
  expect(authority.decide(home, held.id, "escalate", "Cannot undo after sending").state).toBe("escalated");
  expect(authority.card(keeper)).toMatchObject({ id: held.id, target: "123" });
  expect(hold(home, review).next).toContain("Run it once");
  expect(authority.card(home)).not.toBeNull();
});

it("requires a production card even when Always ask me is empty", () => {
  fixture.setList("");
  const { hold, authority } = fixture;
  const held = hold(worker, production);
  expect(authority.card(keeper)?.id).toBe(held.id);
  expect(() => authority.decide(keeper, held.id, "approve", "checked")).toThrow();
});

it("defensively refuses self-approval even if the actor's own slot is assigned", () => {
  const { db, hold, authority, quest } = fixture;
  const { id } = hold(keeper, comment);
  db.prepare("UPDATE held_acts SET approver = ? WHERE id = ?").run(quest.questId, id);
  expect(() => authority.decide(keeper, id, "approve", "checked")).toThrow(/assigned approver/);
});

it("does not answer a production card from a previously unseen, older typed row", () => {
  const { authority, hold, tell, now } = fixture;
  const { id } = hold(worker, production);
  vi.mocked(Date.now).mockReturnValue(now + 10);
  tell(keeper, "late-dispatch", "yes", null, now - 1);
  tell(keeper, "same-millisecond", "yes", null, now);
  expect(authority.card(keeper)?.id).toBe(id);
  tell(keeper, "new", "yes");
  expect(authority.card(keeper)).toBeNull();
});

it("isolates a broken production receipt and notifies once for the card that actually opens", () => {
  const { authority, call, dataDir, opened, warn } = fixture;
  call(worker, production);
  writeFileSync(join(dataDir, "guard", "production-holds", "00000000-0000-0000-0000-000000000000.json"), "{");
  call(worker, "terraform apply");
  call(worker, "tofu apply");
  authority.sweep();
  authority.sweep();
  expect(warn).toHaveBeenCalled();
  expect(opened).toHaveBeenCalledTimes(1);
  expect(opened).toHaveBeenCalledWith(keeper);
  expect(authority.card(keeper)).not.toBeNull();
});

it("opens a production card even when the actor does not call the grant tool", () => {
  const { authority, call } = fixture;
  expect(call(worker, production).output?.block).toBe(true);
  expect(authority.card(keeper)).toBeNull();
  authority.sweep();
  expect(authority.card(keeper)).toMatchObject({ command: production, canReply: true });
  const initial = authority.card(keeper)?.id;
  authority.sweep();
  expect(authority.card(keeper)?.id).toBe(initial);
});

it("opens one exact production card and accepts only a fresh typed yes or its named button", () => {
  const { authority, call, hold, tell, now, repo, db } = fixture;
  const asks = createAsks(db, () => {});
  tell(keeper, "early", "yes");
  const held = hold(worker, production, "early");
  const second = hold(worker, "terraform apply");
  expect(authority.card(keeper)).toMatchObject({ id: held.id, target: "production-east", runLabel: "Run it once" });
  expect(authority.card(worker)).toBeNull();
  expect(() => authority.decide(keeper, held.id, "approve", "safe")).toThrow();
  const next = asks.list().find(({ exact }) => exact?.command === "terraform apply")!;
  expect(next.exact?.canReply).toBe(false);
  vi.mocked(Date.now).mockReturnValue(now + 10);
  tell(keeper, "relayed", "yes", home);
  tell(keeper, "custom", "looks fine");
  tell(keeper, "early", "yes", null, now);
  tell(home, "other-thread", "yes");
  expect(authority.card(keeper)?.id).toBe(held.id);
  tell(keeper, "current", "yes");
  const attempt = call(worker, production);
  expect(attempt.output).toBeUndefined();
  attempt.run();
  authority.sweep();
  expect(authority.card(keeper)?.id).toBe(second.id);
  tell(keeper, "current", "yes");
  expect(authority.card(keeper)?.id).toBe(second.id);
  authority.answerAsk(next.id, next.version, "decline");
  expect(() => authority.answerAsk(next.id, next.version, "approve")).toThrow(/Already answered/);
  expect(call(worker, production).output?.block).toBe(true);
  expect(readFileSync(repo.log, "utf8").trim().split("\n")).toHaveLength(1);
});

it("exposes an escalated act as an ask without granting it from notes, options or a second answer", async () => {
  const { hold, authority, host, db, quest, call, tell, now, repo } = fixture;
  const asks = createAsks(db, () => {});
  registerAskRpc(host.bb, asks, authority);
  const rpc = host.harness.behavior.callRpc;
  const { id } = hold(worker, comment);
  authority.decide(keeper, id, "escalate", "User should check the recipient.");
  authority.decide(home, id, "escalate", "User should approve this send.");
  const [ask] = asks.list(quest.questId);
  expect(ask).toMatchObject({ recommendation: null, defaultAt: null, exact: { kind: "send", command: comment } });
  expect(countOpenAsks(db, quest.questId)).toBe(1);
  const submit = (answer: object) => rpc("ask.answer", { id: ask.id, version: ask.version, answer });
  await expect(rpc("ask.answer", { id: ask.id, version: 1, answer: { action: "approve" } },
    { experimental_caller: { kind: "plugin", pluginId: "other" } })).rejects.toMatchObject({ code: "forbidden" });
  await expect(submit({ action: "words", text: request })).resolves.toMatchObject({ status: "open" });
  await expect(submit({ action: "option", option: 1 })).rejects.toMatchObject({ code: "conflict" });
  expect(call(worker, comment).output?.block).toBe(true);
  expect(countOpenAsks(db, quest.questId)).toBe(1);
  vi.mocked(Date.now).mockReturnValue(now + 10);
  tell(keeper, "typed-yes-for-send", "yes");
  expect(asks.get(ask.id)?.status).toBe("open");
  await expect(submit({ action: "approve" })).resolves.toMatchObject({ status: "answered", answer: { surface: "card" } });
  await expect(submit({ action: "approve" })).rejects.toThrow(/Already answered/);
  const granted = call(worker, comment);
  expect(granted.output).toBeUndefined();
  granted.run();
  expect(call(worker, comment).output?.block).toBe(true);
  authority.sweep();
  expect(asks.get(ask.id)?.exact?.state).toBe("used");
  expect(countOpenAsks(db, quest.questId)).toBe(0);
  expect(readFileSync(repo.log, "utf8").trim().split("\n")).toHaveLength(1);
});

it("registers no unversioned card approval RPC", async () => {
  const { hold, authority, host, call } = fixture;
  host.bb.rpc.register(authorityRpc, authorityHandlers(authority));
  const { id } = hold(worker, production);
  const rpc = host.harness.behavior.callRpc;
  expect(await rpc("heldCard", { threadId: keeper })).toMatchObject({ id, runLabel: "Run it once", command: production });
  await expect(rpc("answerHeldCard", { threadId: keeper, id, decision: "approve" })).rejects.toThrow(/answerHeldCard/);
  expect(call(worker, production).output?.block).toBe(true);
});

it("expires a grant at thirty minutes and voids an unused grant when its issuing Keeper is replaced", () => {
  const { hold, authority, call, db, dataDir, quest, now } = fixture;
  const expiring = hold(worker, comment);
  const { digest } = readGuardRecords(grantDirectory(dataDir, worker)).at(-1)!.match.act;
  const path = join(grantDirectory(dataDir, worker), "pending", digest, `${expiring.id}.json`);
  expect(authority.decide(keeper, expiring.id, "approve", "Target checked; comment can be deleted").state).toBe("approved");
  vi.mocked(Date.now).mockReturnValue(now + 30 * 60_000);
  expect(existsSync(path)).toBe(true);
  authority.sweep();
  expect(existsSync(path)).toBe(false);
  expect(call(worker, comment).output?.block).toBe(true);
  const revoked = hold(worker, review);
  authority.decide(keeper, revoked.id, "approve", "Target checked; reviewer can be removed");
  const waiting = hold(worker, comment);
  replaceKeeper(db, quest.questId, 1, "thr_next", "Replacement", Date.now());
  expect(db.prepare("SELECT state FROM held_acts WHERE id = ?").pluck().get(revoked.id)).toBe("expired");
  expect(call(worker, review).output?.block).toBe(true);
  const repeated = hold(worker, review);
  expect(repeated).toMatchObject({ state: "waiting", next: expect.stringContaining("thr_next") });
  expect(repeated.id).not.toBe(revoked.id);
  expect(() => authority.decide(keeper, waiting.id, "approve", "safe")).toThrow();
  expect(authority.decide("thr_next", waiting.id, "decline", "Leave it stopped").state).toBe("declined");
});
