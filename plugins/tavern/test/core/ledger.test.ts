import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { changePlan, emptyPlan } from "../../src/core/plan.ts";
import { firstHomeMessage, firstLedgerMessage, LEDGER_SECTIONS } from "../../src/core/ledger.ts";
import { newQuestId } from "../../src/core/ids.ts";
import { openDatabase } from "../../src/store/db.ts";
import { readFirstLedgerMessage, readLedger, readWorkerLedger } from "../../src/store/ledger.ts";
import { writePlan } from "../../src/store/plans.ts";
import { putNote } from "../../src/store/notes.ts";
import { createQuest } from "../../src/store/quests.ts";

it("retains waiting ravens, home notes and all 50 quest names without ids in the handoff ceiling", () => {
  const home = { kind: "home", questId: newQuestId(), name: "Home", shortName: "home", title: "Home", mandate: "Lead", state: "open", outpostId: null } as const;
  const open = Array.from({ length: 50 }, (_, index) => ({ ...home, questId: newQuestId(), kind: index % 3 ? "quest" as const : "outpost" as const,
    name: `Track ${index + 1}`, title: "🌿".repeat(80) + "\nMore" }));
  const message = firstHomeMessage(home, [{ id: "remember", text: "Read before routing" }], open,
    { handoffMessageBytes: 8_000, handoffSectionBytes: 500 },
    { count: 80, items: [{ line: "See the report" }, { line: "🌿".repeat(300) }] });
  expect(Buffer.byteLength(message)).toBeLessThanOrEqual(6_000);
  expect(message).toContain("Read before routing");
  expect(message).toContain("Waiting ravens (80; unverified leads)");
  expect(message).toContain("- See the report");
  expect(message).not.toMatch(/�|(?:qst|thr)_/);
  for (const quest of open) expect(message).toContain(`- ${quest.name} (${quest.kind})`);
  expect(message.split("\n").filter((line) => line.startsWith("- Track "))).toHaveLength(50);
});

it("reads only the named quest in each section and bounds the handoff by bytes", async () => {
  const { bb, harness } = createFakePluginHost();
  try {
    const db = openDatabase(bb.storage);
    const create = (name: string) => createQuest(db, {
      kind: "quest", shortName: name, title: name, mandate: name, keeper: { threadId: `thr_${name}`, name },
    }, 0);
    const a = create("alpha"), b = create("bravo");
    for (const quest of [a, b]) {
      const id = quest.shortName;
      const plan = changePlan(emptyPlan(), { basedOn: 0, section: "notes", id, text: id });
      writePlan(db, quest.questId, plan);
      putNote(db, { questId: quest.questId, owner: "keeper", key: id, title: id, kind: "status", path: `/${id}.md`,
        authorThread: `thr_${id}`, authorRole: "keeper", authorName: id, bytes: 0, updated: 0,
        localOnly: 1, command: null, url: null, externalId: null });
      db.prepare("INSERT INTO asks (id, quest_id, question, options, recommendation, meanwhile, held_act_id, version, answer) VALUES (?, ?, ?, '[]', NULL, NULL, NULL, 1, NULL)").run(id, quest.questId, id);
      db.prepare(`INSERT INTO held_acts (id, quest_id, actor_thread_id, kind, exact_act, target, approver, state)
        VALUES (?, ?, ?, 'production', '{}', ?, 'user', 'waiting')`).run(id, quest.questId, id, id);
      db.prepare("INSERT INTO workers (thread_id, quest_id, job, name, model_family, state) VALUES (?, ?, 'smith', ?, 'test', 'active')").run(id, quest.questId, id);
      db.prepare("INSERT INTO verdicts (id, quest_id, checker_thread_id, maker_thread_id, commit_sha, checker_model_family, maker_model_family, result, evidence) VALUES (?, ?, ?, ?, 'sha', 'one', 'two', 'verified', '[]')")
        .run(id, quest.questId, id, id);
      db.prepare("INSERT INTO history (quest_id, at, kind, detail) VALUES (?, 0, ?, '{}')").run(quest.questId, id);
      db.prepare(`INSERT INTO wakes (id, quest_id, kind, next_at, note, created_at, created_by, history_after)
        VALUES (?, ?, 'once', 60000, ?, 0, ?, 0)`).run(id, quest.questId, id, `thr_${id}`);
    }
    for (const section of LEDGER_SECTIONS) {
      const read = JSON.stringify(readLedger(db, a.questId, section));
      expect(read).toContain("alpha");
      expect(read).not.toContain("bravo");
    }
    db.prepare(`INSERT INTO asks (id, quest_id, question, options, version, withdrawn_reason)
      VALUES ('withdrawn', ?, 'Withdrawn question', '[]', 1, 'Superseded')`).run(a.questId);
    db.prepare(`INSERT INTO held_acts (id, quest_id, actor_thread_id, kind, exact_act, target, approver, state)
      VALUES ('settled', ?, 'alpha', 'send', '{}', 'example', 'user', 'declined')`).run(a.questId);
    db.prepare(`INSERT INTO asks (id, quest_id, question, options, version, held_act_id)
      VALUES ('settled', ?, 'Settled act', '[]', 1, 'settled')`).run(a.questId);
    expect(readWorkerLedger(db, "alpha", a.questId, "asks", 0).items).toEqual([
      { id: "alpha", question: "alpha", version: 1 },
    ]);
    expect(readFirstLedgerMessage(db, a.questId)).toContain("Held acts:\n- alpha");
    expect(readFirstLedgerMessage(db, a.questId)).not.toContain("bravo");
    db.prepare("INSERT INTO history (quest_id, at, kind, detail) VALUES (?, 1, 'another', '{}')").run(a.questId);
    expect(readLedger(db, a.questId, "history", 0, 1)).toMatchObject({ nextOffset: 1 });
    expect(readLedger(db, a.questId, "history", 1, 1)).toMatchObject({ items: [{ kind: "alpha" }], nextOffset: null });
    const long = "🌿".repeat(8_000);
    const message = firstLedgerMessage(a, { ...emptyPlan(), notes: [{ id: "next", text: "Read me first" }],
      deliverables: [{ id: "long", text: long, state: "claimed" }] });
    expect(Buffer.byteLength(message)).toBeLessThanOrEqual(6_000);
    expect(message).toContain("Read me first");
    expect(message).not.toContain("�");
    const handoff = firstLedgerMessage(a, { ...emptyPlan(), doneWhen: [{ id: "must", text: "Keep this whole" }] },
      { "Open asks": ["Short", "🌿".repeat(100)] }, undefined,
      { handoffMessageBytes: 300, handoffSectionBytes: 30 });
    expect(Buffer.byteLength(handoff)).toBeLessThanOrEqual(300);
    expect(handoff.indexOf("must: Keep this whole")).toBeLessThan(handoff.indexOf("Open asks:"));
    expect(handoff.split("Open asks:\n")[1]).toBe("- Short");
  } finally {
    await harness.lifecycle.dispose();
  }
});
