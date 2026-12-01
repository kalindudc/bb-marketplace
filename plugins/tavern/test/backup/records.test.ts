// @vitest-environment node
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "../../src/server/migrations";
import { SettingsStore } from "../../src/server/settings/store";
import { BackupRecords } from "../../src/server/backup/records";

function setup() {
  const db = new Database(":memory:");
  for (const sql of MIGRATIONS) db.exec(sql);
  const settings = new SettingsStore(db, () => 12345);
  return { db, settings, records: new BackupRecords(db, settings) };
}
function populate(f: ReturnType<typeof setup>) {
  f.db.prepare("INSERT INTO questlog_logs(thread_id,next_id,hydrated) VALUES('thread',33,1)").run();
  f.db.prepare("INSERT INTO questlog_reserved(thread_id,id) VALUES('thread','20')").run();
  f.db.prepare("INSERT INTO tavern_events(at,keeper_thread_id,board_quest_id,actor,type,text,data) VALUES(1,NULL,NULL,?,?,?,?)").run('{"kind":"tavern"}', "backup.fixture", "A private note", '{}');
}
describe("Tavern records snapshots", () => {
  it("round-trips hand-off and match hints without exporting active outside ask offers", () => {
    const source = setup(), target = setup();
    try {
      const note = { id: "k7m2", keeperThreadId: "elm", at: 1, arrivedAt: 2, assignedAt: 3, line: "Check the lantern",
        link: "https://chat.example/note/42", links: [], matchedQuestIds: ["q"], matches: [{ questId: "q", keeperThreadId: "elm" }],
        state: "waiting", reason: "Matched a quest", outcome: null, questId: "q", reply: null, handoffs: 1, nextAskHandle: 3 };
      const put = source.db.prepare("INSERT INTO tavern_records(kind,id,data) VALUES(?,?,?)");
      put.run("ravens", note.id, JSON.stringify(note));
      put.run("ravenAskOffers", note.id, JSON.stringify({ source: "/local/reader", nextHandle: 3, entries: [] }));
      const snapshot = source.records.capture();
      const invalid = structuredClone(snapshot);
      invalid.tables.tavern_records!.rows.find(row => row.kind === "ravens")!.data = JSON.stringify({ ...note, handoffs: -1 });
      expect(() => target.records.restore(invalid)).toThrow();
      target.records.restore(snapshot);
      const data = target.db.prepare("SELECT data FROM tavern_records WHERE kind='ravens' AND id=?").pluck().get(note.id);
      expect(JSON.parse(String(data))).toEqual(note);
      expect(target.db.prepare("SELECT 1 FROM tavern_records WHERE kind='ravenAskOffers'").get()).toBeUndefined();
    } finally { source.db.close(); target.db.close(); }
  });
  it("restores legacy done, stopped and archived-release members with import events", () => {
    const source = setup(), target = setup();
    try {
      const rows = [
        ["done-member", "done", { restSince: 30, initialBriefAt: 4 }, "resting"],
        ["stopped-member", "stopped", { archivePending: false }, "stopped"],
        ["released-member", "stopped", { archivedAt: 50, released: { reason: "Finished", decisionId: "decision" } }, "archived"],
      ] as const;
      for (const [id, state, runtime] of rows) {
        const member = { threadId: id, classId: "smith", characterId: null, role: "member", keeperThreadId: "keeper", boardQuestId: null, waypointId: null, errand: true, title: null, place: "rest", state, doing: null, createdAt: 1, lastActiveAt: 2, lastReportAt: state === "done" ? 29 : null, strikes: 0, verifiedWins: 0 };
        source.db.prepare("INSERT INTO tavern_records(kind,id,data) VALUES('members',?,?)").run(id, JSON.stringify(member));
        source.db.prepare("INSERT INTO tavern_runtime(thread_id,data) VALUES(?,?)").run(id, JSON.stringify(runtime));
      }
      const bundle = source.records.capture();
      target.records.validate(bundle);
      expect(target.records.empty()).toBe(true);
      target.records.restore(bundle);
      for (const [id, , , engagement] of rows) {
        const member = target.db.prepare("SELECT data FROM tavern_records WHERE kind='members' AND id=?").pluck().get(id) as string;
        expect(JSON.parse(member)).toMatchObject({ engagement, state: "idle" });
        const runtime = JSON.parse(target.db.prepare("SELECT data FROM tavern_runtime WHERE thread_id=?").pluck().get(id) as string);
        expect(runtime).not.toHaveProperty("released"); expect(runtime).not.toHaveProperty("archivePending");
        expect(runtime).not.toHaveProperty("restSince");
        if (id === "released-member") expect(runtime.memberEngagement.archive).toEqual({ disposition: "released", resumeTo: "released" });
        const events = target.db.prepare("SELECT data FROM tavern_events WHERE type='member.engagement-imported' AND json_extract(data,'$.memberThreadId')=?").pluck().all(id) as string[];
        expect(events.map(value => JSON.parse(value).engagement)).toEqual([{ from: null, to: engagement }]);
      }
    } finally { source.db.close(); target.db.close(); }
  });
  it("restores grant history without restoring active permission", () => {
    const source = setup(), target = setup();
    try {
      const insert = source.db.prepare("INSERT INTO tavern_records(kind,id,data) VALUES('shellGrants',?,?)");
      const record = { keeperThreadId: "lead", memberThreadId: "member", boardQuestId: "quest", target: { act: "publish", command: "npm publish", cwd: "/repo", digest: "a".repeat(64) }, scope: "once", by: "user", issuedAt: 1, changedAt: 2 };
      insert.run("active", JSON.stringify({ id: "active", ...record, state: "issued" }));
      insert.run("spent", JSON.stringify({ id: "spent", ...record, state: "used" }));
      target.records.restore(source.records.capture());
      const restored = target.db.prepare("SELECT data FROM tavern_records WHERE kind='shellGrants' ORDER BY id").all() as { data: string }[];
      expect(restored.map(row => JSON.parse(row.data).state)).toEqual(["expired", "used"]);
    } finally { source.db.close(); target.db.close(); }
  });
  it("does not export or restore local setup proposals", () => {
    const source = setup(), target = setup();
    try {
      source.db.prepare("INSERT INTO tavern_setup_proposals(id,data) VALUES('pending',?)")
        .run(JSON.stringify({ proposal: { state: "pending" } }));
      const snapshot = source.records.capture();
      expect(snapshot.tables).not.toHaveProperty("tavern_setup_proposals");
      expect(source.records.empty()).toBe(true);
      snapshot.tables.tavern_setup_proposals = { columns: ["id", "data"], rows: [] };
      expect(() => target.records.restore(snapshot)).toThrow(/not a Tavern records table/);
      expect(target.records.empty()).toBe(true);
    } finally { source.db.close(); target.db.close(); }
  });
  it("does not copy the install's speech attempt count through a portable backup", () => {
    const source = setup(), target = setup();
    try {
      populate(source);
      const addQuota = (fixture: ReturnType<typeof setup>, attempts: number) =>
        fixture.db.prepare("INSERT INTO tavern_dialogue_daily(day,seat,attempts,latest) VALUES(1,'',?,1)").run(attempts);
      addQuota(source, 10);
      addQuota(target, 5);
      const snapshot = source.records.capture();
      expect(snapshot.tables).not.toHaveProperty("tavern_dialogue_daily");
      const forged = structuredClone(snapshot);
      forged.tables.tavern_dialogue_daily = { columns: ["day", "seat", "attempts", "latest"], rows: [] };
      expect(() => target.records.restore(forged)).toThrow("not a Tavern records table");
      target.records.restore(snapshot);
      expect(target.db.prepare("SELECT attempts FROM tavern_dialogue_daily").pluck().get()).toBe(5);
    } finally { source.db.close(); target.db.close(); }
  });
  it("excludes the live brake from capture and refuses a portable brake on restore", () => {
    const source = setup(), target = setup();
    source.db.prepare("INSERT INTO tavern_records(kind,id,data) VALUES('stopAll','tavern',?)")
      .run(JSON.stringify({ state: "stopped", since: 1, by: { kind: "user" }, receipt: null }));
    const snapshot = source.records.capture();
    expect(snapshot.tables.tavern_records!.rows.some(row => row.kind === "stopAll")).toBe(false);
    snapshot.tables.tavern_records!.rows.push({ kind: "stopAll", id: "tavern", data: JSON.stringify({ state: "running" }), archived_at: null });
    expect(() => target.records.restore(snapshot)).toThrow(/private|Private/);
    expect(target.db.prepare("SELECT * FROM tavern_records WHERE kind='stopAll'").all()).toEqual([]);
  });
  it("round-trips a soft-deleted quest until its purge", () => {
    const source = setup(), target = setup();
    const quest = { id: "deleted-quest", keeperThreadId: "keeper", title: "Private work", short: "Private work", phase: "done", planVersion: 0, greenlitVersion: null, createdAt: 1, updatedAt: 2, endedAt: 2, archivedAt: 3, deletedAt: 3 };
    source.db.prepare("INSERT INTO tavern_records(kind,id,data,archived_at) VALUES('quests',?,?,?)").run(quest.id, JSON.stringify(quest), quest.archivedAt);
    target.records.restore(source.records.capture());
    const row = target.db.prepare("SELECT data FROM tavern_records WHERE kind='quests' AND id=?").get(quest.id) as { data: string };
    expect(JSON.parse(row.data)).toEqual(quest);
  });
  it("keeps discovery generations private and refuses restore beside existing discovery authority", () => {
    const source = setup(), target = setup(); populate(source);
    for (const fixture of [source, target]) fixture.db.exec(`CREATE TABLE IF NOT EXISTS tavern_placement_discoveries (
      keeper_thread_id TEXT PRIMARY KEY, generation INTEGER NOT NULL, record_json TEXT NOT NULL, updated_at INTEGER NOT NULL
    )`);
    const insert = (fixture: ReturnType<typeof setup>) => fixture.db.prepare("INSERT INTO tavern_placement_discoveries(keeper_thread_id,generation,record_json,updated_at) VALUES(?,1,?,1)")
      .run("keeper", '{"sourceReadOnly":true}');
    insert(source);
    const snapshot = source.records.capture();
    expect(snapshot.tables).not.toHaveProperty("tavern_placement_discoveries");
    expect(snapshot.tables.tavern_events!.rows).toHaveLength(1);
    for (const rows of [[], [{ keeper_thread_id: "forged", generation: 1, record_json: "{}", updated_at: 1 }]]) {
      const forged = structuredClone(snapshot);
      forged.tables.tavern_placement_discoveries = { columns: ["keeper_thread_id", "generation", "record_json", "updated_at"], rows };
      expect(() => target.records.restore(forged)).toThrow("not a Tavern records table");
      expect(target.records.empty()).toBe(true);
    }
    insert(target);
    expect(Object.values(target.records.counts()).every(count => count === 0)).toBe(true);
    expect(target.records.empty()).toBe(false);
    expect(() => target.records.restore(snapshot)).toThrow("empty");
    expect(target.db.prepare("SELECT keeper_thread_id,generation FROM tavern_placement_discoveries").all()).toEqual([{ keeper_thread_id: "keeper", generation: 1 }]);
    expect(Object.values(target.records.counts()).every(count => count === 0)).toBe(true);
  });
  it("does not blanket-exclude future placement authority tables", () => {
    const source = setup();
    source.db.exec("CREATE TABLE tavern_placement_future_authority (record_json TEXT NOT NULL)");
    expect(() => source.records.capture()).toThrow("Unsupported Tavern records table: tavern_placement_future_authority");
    expect(() => source.records.empty()).toThrow("Unsupported Tavern records table: tavern_placement_future_authority");
  });
  it("excludes live placement authority and host-local source pins from portable capture", () => {
    const source = setup(); populate(source);
    for (const table of ["tavern_placements", "tavern_source_snapshots"])
      source.db.prepare(`INSERT INTO ${table}(id,data) VALUES(?,?)`).run(table, '{"private":true}');
    const snapshot = source.records.capture();
    expect(snapshot.tables).not.toHaveProperty("tavern_placements");
    expect(snapshot.tables).not.toHaveProperty("tavern_source_snapshots");
    expect(snapshot.tables.tavern_events!.rows).toHaveLength(1);
    expect(source.records.empty()).toBe(false);
  });
  it("refuses imported private authority even when its table contains no rows", () => {
    for (const table of ["tavern_placements", "tavern_source_snapshots"]) {
      const source = setup(), target = setup(), snapshot = source.records.capture();
      snapshot.tables[table] = { columns: ["id", "data"], rows: [] };
      expect(() => target.records.restore(snapshot)).toThrow("not a Tavern records table");
      expect(target.records.empty()).toBe(true);
    }
  });
  it("treats any private placement or source row as nonempty during restore", () => {
    for (const table of ["tavern_placements", "tavern_source_snapshots"]) {
      const source = setup(); populate(source);
      const snapshot = source.records.capture(), target = setup();
      target.db.prepare(`INSERT INTO ${table}(id,data) VALUES(?,?)`).run("existing", '{"private":true}');
      expect(Object.values(target.records.counts()).every(count => count === 0)).toBe(true);
      expect(target.records.empty()).toBe(false);
      expect(() => target.records.restore(snapshot)).toThrow("empty");
      expect(target.db.prepare(`SELECT id FROM ${table}`).get()).toEqual({ id: "existing" });
      expect(Object.values(target.records.counts()).every(count => count === 0)).toBe(true);
    }
  });
  it("does not read an unsupported future Tavern credential table", () => {
    const source = setup();
    source.db.exec("CREATE TABLE tavern_credentials (token TEXT NOT NULL)");
    source.db.prepare("INSERT INTO tavern_credentials(token) VALUES(?)").run("fixture-not-a-secret");
    expect(() => source.records.capture()).toThrow("Unsupported Tavern records table");
  });
  it("round trips records and journal id reservations into an empty database", () => {
    const source = setup(); populate(source);
    const snapshot = source.records.capture(), target = setup();
    expect(target.records.empty()).toBe(true);
    target.records.restore(snapshot);
    expect(target.db.prepare("SELECT next_id FROM questlog_logs").get()).toMatchObject({ next_id: 33 });
    expect(target.db.prepare("SELECT id FROM questlog_reserved").get()).toMatchObject({ id: "20" });
    expect(target.db.prepare("SELECT text FROM tavern_events").get()).toMatchObject({ text: "A private note" });
    expect(target.records.counts()).toEqual(source.records.counts());
    expect(snapshot.tables).not.toHaveProperty("tavern_settings");
    expect(snapshot.tables).not.toHaveProperty("tavern_insight_meta");
  });
  it("round trips spend receipts and Burn measurements, not host-local cursors", () => {
    const source = setup(), target = setup();
    source.db.prepare("INSERT INTO tavern_spend_receipts VALUES(?,?,?,?,?,?)").run("lead", "Guarded local session", "s1", "e1", 123, 1000);
    source.db.prepare("INSERT INTO tavern_spend_burn VALUES(?,?,?)").run("lead", 124, '{"turns":[]}');
    source.db.prepare("INSERT INTO tavern_spend_inputs VALUES(?,?,?,?)").run("lead", "1:2", 300, 0);
    const backup = source.records.capture();
    expect(backup.tables).not.toHaveProperty("tavern_spend_inputs");
    target.records.restore(backup);
    expect(target.db.prepare("SELECT usd_nanos FROM tavern_spend_receipts").get()).toEqual({ usd_nanos: 1000 });
    expect(target.db.prepare("SELECT read_at,data FROM tavern_spend_burn").get()).toEqual({ read_at: 124, data: '{"turns":[]}' });
    expect(target.db.prepare("SELECT * FROM tavern_spend_inputs").all()).toEqual([]);
  });
  it("preserves the SQLite id high-water mark after redo history was pruned", () => {
    const source = setup(); populate(source);
    source.db.prepare("INSERT INTO questlog_history(id,thread_id,before_data,after_data,action,actor,state) VALUES(100,'thread','{}','{}','old',?,'redo')").run('{"kind":"user"}');
    source.db.prepare("DELETE FROM questlog_history WHERE state='redo'").run();
    const target = setup(); target.records.restore(source.records.capture());
    const inserted = target.db.prepare("INSERT INTO questlog_history(thread_id,before_data,after_data,action,actor,state) VALUES('thread','{}','{}','next',?,'undo')").run('{"kind":"user"}');
    expect(inserted.lastInsertRowid).toBe(101);
  });
  it("previews validation without retaining any inserted row", () => {
    const source = setup(); populate(source);
    const target = setup();
    const sequenceBefore = target.db.prepare("SELECT * FROM sqlite_sequence").all();
    target.records.validate(source.records.capture());
    expect(target.records.empty()).toBe(true);
    expect(target.db.prepare("SELECT * FROM sqlite_sequence").all()).toEqual(sequenceBefore);
  });
  it("upgrades a settings undo snapshot when it came from legacy records", () => {
    const source = setup(), target = setup();
    try {
      source.settings.update({ revision: 0, patch: { keepers: { alwaysAsk: ["production"] } }, why: "Initial fixture" });
      const change = source.settings.update({ revision: 1, patch: { keepers: { alwaysAsk: ["merge"] } }, why: "Change fixture" })!;
      target.records.restore(source.records.capture(), true);
      target.settings.update({ revision: target.settings.snapshot().revision, patch: { keepers: { alwaysAsk: ["merge", "cluster-write"] } }, why: "Restore configuration" });
      target.settings.undo(change.id, "Undo the legacy change");
      expect(target.settings.read().keepers.alwaysAsk).toEqual(["production", "cluster-write"]);
    } finally { source.db.close(); target.db.close(); }
  });
  it("refuses sequence names outside owned autoincrement tables", () => {
    for (const name of ["credentials", "tavern_records"]) {
      const source = setup(); populate(source);
      const snapshot = source.records.capture(), target = setup(); snapshot.sequences[name] = 100;
      expect(() => target.records.restore(snapshot)).toThrow("table"); expect(target.records.empty()).toBe(true);
    }
  });
  it("never overwrites existing data", () => {
    const source = setup(); populate(source);
    const target = setup(); populate(target);
    const before = target.records.capture();
    expect(() => target.records.restore(source.records.capture())).toThrow("empty");
    expect(target.records.capture()).toEqual(before);
  });
  it("validates every row and rolls back all records if the last row violates a SQL constraint", () => {
    const source = setup(); populate(source);
    const snapshot = source.records.capture(), target = setup();
    snapshot.tables.questlog_history!.rows.push({ id: 1, thread_id: "thread", before_data: '{}', after_data: '{}', action: "bad", actor: '{"kind":"tavern"}', state: "invalid" });
    expect(() => target.records.restore(snapshot)).toThrow("CHECK");
    expect(target.records.empty()).toBe(true);
  });
  it("refuses forged tables, columns, invalid JSON and missing required values", () => {
    const source = setup(); populate(source);
    for (const mutate of [
      (s: ReturnType<BackupRecords["capture"]>) => { s.tables.credentials = { columns: ["token"], rows: [{ token: "not read" }] }; },
      (s: ReturnType<BackupRecords["capture"]>) => { s.tables.tavern_events!.rows[0]!.data = "not JSON"; },
      (s: ReturnType<BackupRecords["capture"]>) => { s.tables.tavern_events!.rows[0]!.at = null; },
      (s: ReturnType<BackupRecords["capture"]>) => { s.tables.tavern_events!.columns.push("injected"); },
    ]) {
      const snapshot = source.records.capture(), target = setup(); mutate(snapshot);
      expect(() => target.records.restore(snapshot)).toThrow();
      expect(target.records.empty()).toBe(true);
    }
  });
});
