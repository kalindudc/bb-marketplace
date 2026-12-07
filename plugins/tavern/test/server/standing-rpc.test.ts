import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { matchToolCall } from "../../src/core/matcher.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { isHeld } from "../../src/core/held-acts.ts";
import { claimGrant, grantDirectory, issueGrant } from "../../src/guard/grants-file.ts";
import { createStandingAccess, liveStanding, standingForWorkerWake } from "../../src/server/live-standing.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { enqueueWake } from "../../src/store/outbox.ts";
import { registerStandingRpc } from "../../src/server/rpc.ts";
import { openDatabase } from "../../src/store/db.ts";
import { getOrInsertHeld } from "../../src/store/held-acts.ts";
import { createJournalStore } from "../../src/store/journal.ts";
import { readFirstLedgerMessage, readLedger, readWorkerLedger } from "../../src/store/ledger.ts";
import { writePlan } from "../../src/store/plans.ts";
import { createQuest } from "../../src/store/quests.ts";
import { replaceKeeper } from "../../src/store/slots.ts";
import { insertWorker } from "../../src/store/workers.ts";
import { emptyPlan } from "../../src/core/plan.ts";

const keeper = "thr_keeper", worker = "thr_worker", other = "thr_other";
let fixture: ReturnType<typeof setup>;
function setup() {
  const root = mkdtempSync(join(tmpdir(), "tavern-standing-"));
  const host = createFakePluginHost({ pluginId: "tavern", dataDir: root });
  const db = openDatabase(host.bb.storage);
  const quest = (name: string, threadId: string) => createQuest(db, { kind: "quest", shortName: name,
    title: name, mandate: name + " goal", keeper: { name, threadId } }, 0);
  const { questId } = quest("Shared", keeper);
  quest("Unrelated", other);
  insertWorker(db, { threadId: worker, questId, name: "Worker", family: "fixture", job: "smith", brief: "Verify the first patch" });
  const journal = createJournalStore(db, () => {});
  const now = 10;
  const access = createStandingAccess(host.bb.storage.kv);
  const dataDir = join(root, "plugins/tavern");
  const read = liveStanding(db, journal, TAVERN, dataDir, async () => ({ state: "On track", reason: "Work remains open" }), () => now);
  registerStandingRpc(host.bb, read, access);
  const get = async (threadId: string, token?: string) =>
    host.harness.behavior.callRpc("standing.get", { threadId, token: token ?? await access.token(threadId) }) as Promise<{ text: string }>;
  const hold = (actor: string, state: string, expiry = now + 5) => {
    const args = { command: "gh pr comment 42 --body fixture", timeout: 15 };
    const match = matchToolCall("bash", args, { cwd: "/tmp/repo" });
    if (!isHeld(match)) throw new Error("Missing fixture hold");
    const { row } = getOrInsertHeld(db, questId, actor, state + actor + expiry, match, "user");
    db.prepare("UPDATE held_acts SET state = ?, grant_expiry = ? WHERE id = ?").run(state, expiry, row.id);
    return row.id;
  };
  return { host, db, get, hold, journal, questId, access, read, root, dataDir };
}
beforeEach(() => { fixture = setup(); });
afterEach(async () => {
  await fixture.host.harness.lifecycle.dispose();
  rmSync(fixture.root, { recursive: true, force: true });
});

it("serves only the caller's member block and refuses unknown or impersonated threads", async () => {
  const { access, get, host } = fixture;
  const keeperToken = await access.token(keeper);
  expect((await get(keeper)).text).toContain("Shared goal");
  expect((await get(keeper)).text).not.toContain("Unrelated");
  expect((await get(worker)).text).toContain("Verify the first patch");
  expect((await get(worker)).text).toContain("Reports to: thr_keeper");
  await expect(get(other, keeperToken)).rejects.toMatchObject({ code: "forbidden" });
  await expect(get("thr_unmanaged")).rejects.toMatchObject({ code: "forbidden" });
  expect(await createStandingAccess(host.bb.storage.kv).token(keeper)).toBe(keeperToken);
});

it("gives a fenced Keeper only the pointer to the current holder", async () => {
  const { get, db, questId } = fixture;
  replaceKeeper(db, questId, 1, "thr_replacement", "handoff", 0);
  expect(await get(keeper)).toEqual({ text: "You no longer hold this quest. The current Keeper is thr_replacement." });
  expect((await get(worker)).text).toContain("Reports to: thr_replacement");
});

it("uses the live plan, journal, asks and grant state without transferring another actor's invocation", async () => {
  const { db, questId, journal, hold, get, dataDir } = fixture;
  const note = { id: "decision-fixture", text: "Keep the original" };
  writePlan(db, questId, { ...emptyPlan(), changeCount: 1, notes: [note] });
  const step = journal.add(keeper, { text: "Check the patch" });
  journal.editFromClient(keeper, { action: "start", id: step });
  const ask = db.prepare("INSERT INTO asks (id, quest_id, question, options, version, answer) VALUES (?, ?, ?, '[]', 1, ?)");
  ask.run("open", questId, "Which patch?", null);
  for (const at of [1, 5, 3, 2, 4]) {
    ask.run("answered-" + at, questId, "Question " + at, JSON.stringify({ at, text: "Pick " + at }));
  }
  const waiting = hold(keeper, "waiting"), approved = hold(worker, "approved");
  const before = (await get(keeper)).text;
  expect(before).toContain(note.id + ": " + note.text);
  expect(readFirstLedgerMessage(db, questId)).toContain(note.id + ": " + note.text);
  expect(before).toContain("doing: Check the patch");
  expect(before).toContain("open v1: Which patch?");
  expect(before).toMatch(/answered-5.*\n.*answered-4.*\n.*answered-3/);
  expect(before).not.toContain("answered-2");
  expect(before).toContain(waiting);
  expect(before).not.toContain("gh pr comment");
  expect((await get(worker)).text).toContain(approved);
  expect((await get(worker)).text).toContain('"timeout":15');
  expect(readLedger(db, questId, "held").items).toContainEqual(expect.objectContaining({
    id: approved, exact_act: expect.objectContaining({ act: expect.objectContaining({ input: { command: "gh pr comment 42 --body fixture", timeout: 15 } }) }),
  }));
  expect(readWorkerLedger(db, worker, questId, "held", 0).items.map(({ id }) => id)).toEqual([approved]);
  const match = matchToolCall("bash", { command: "gh pr comment 42 --body fixture", timeout: 15 }, { cwd: "/tmp/repo" });
  if (!isHeld(match)) throw new Error("Missing fixture hold");
  const dir = grantDirectory(dataDir, worker);
  issueGrant(dir, { threadId: worker, digest: match.act.digest, expiresAt: Date.now() + 60_000 }, approved);
  expect(claimGrant(dir, worker, match.act.digest)).toBe(approved);
  expect((await get(worker)).text).not.toContain("gh pr comment");
});

it("puts the same live block in a remote worker's wake without duplicating it on a local Pi wake", async () => {
  const { host, db, questId, read } = fixture;
  const local = "thr_local";
  insertWorker(db, { threadId: local, questId, name: "Local", family: "fixture", job: "smith", brief: "Check locally" });
  host.harness.sdk.stub("system.config", () => ({ primaryHostId: "local" }));
  host.harness.sdk.stub("threads.get", ({ threadId }) => makeThreadResponse({ id: threadId, providerId: "pi", environmentId: threadId }));
  host.harness.sdk.stub("environments.get", ({ environmentId }) => ({ hostId: environmentId === local ? "local" : "remote" }));
  const event = "a".repeat(300);
  for (const threadId of [worker, local]) enqueueWake(db, { questId, threadId, id: threadId, kind: "tell", event }, 1);
  const packets = new Map<string, string>();
  await sweepOutbox(db, async ({ threadId, input }) => {
    if (input?.[0]?.type === "text") packets.set(threadId, input[0].text);
    return { ok: true, delivery: "sent", messageSequence: 1 };
  }, TAVERN, () => 10, undefined, undefined, 512, undefined, standingForWorkerWake(host.bb, db, read));
  expect(packets.get(worker)).toContain(await read(worker));
  expect(packets.get(worker)?.startsWith(event + "\n\n")).toBe(true);
  expect(Buffer.byteLength(packets.get(worker)!)).toBeGreaterThan(512);
  expect(packets.get(local)).not.toContain("TAVERN STANDING");
  expect(packets.get(local)?.startsWith(event + "\n\n")).toBe(true);
});
