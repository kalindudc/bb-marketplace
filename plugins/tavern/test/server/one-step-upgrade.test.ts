// @vitest-environment node
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { MIGRATIONS } from "../../src/server/migrations";
import { SettingsStore } from "../../src/server/settings/store";
import { fixtureAsk } from "../../src/ui/thread/fixtures";

it.each([
  [["production", "merge"], ["production", "merge", "cluster-write"]],
  [["cluster-write", "production"], ["cluster-write", "production"]],
  [[], []],
])("upgrades the stored Always ask list %j without silently removing cluster asks", (old, expected) => {
  const db = new Database(":memory:");
  try {
    for (const sql of MIGRATIONS.slice(0, -1)) db.exec(sql);
    db.prepare("INSERT INTO tavern_settings(id,revision,data) VALUES (1,7,?)").run(JSON.stringify({ user: { keepers: { alwaysAsk: old } } }));
    db.exec(MIGRATIONS.at(-1)!);
    expect(new SettingsStore(db).read().keepers.alwaysAsk).toEqual(expected);
  } finally { db.close(); }
});

it("uses the new Always ask defaults for a fresh install", () => {
  const db = new Database(":memory:");
  try {
    for (const sql of MIGRATIONS) db.exec(sql);
    expect(new SettingsStore(db).read().keepers.alwaysAsk).toEqual(["cluster-write", "production", "credential", "sends-as-you"]);
  } finally { db.close(); }
});

it.each([{ old: ["production"] }, { old: [] }])("keeps legacy Undo snapshots safe for $old", ({ old }) => {
  const db = new Database(":memory:");
  try {
    for (const sql of MIGRATIONS.slice(0, -1)) db.exec(sql);
    db.prepare("INSERT INTO tavern_settings(id,revision,data) VALUES (1,2,?)").run(JSON.stringify({ user: { keepers: { alwaysAsk: ["credential"] } } }));
    db.prepare("INSERT INTO tavern_setting_changes(id,at,by,reason,changes,undo_data) VALUES ('old',1,'user','Fixture','[]',?)").run(JSON.stringify({
      reversible: true, changes: [{ path: "user.keepers.alwaysAsk", from: old, to: ["credential"], hadBefore: true, hadAfter: true }],
    }));
    db.exec(MIGRATIONS.at(-1)!);
    const store = new SettingsStore(db);
    store.undo("old", "Undo the fixture change");
    expect(store.read().keepers.alwaysAsk).toEqual(old.length ? [...old, "cluster-write"] : []);
  } finally { db.close(); }
});

it("withdraws legacy pending cluster approvals rather than accepting stale confirmation", () => {
  const db = new Database(":memory:");
  try {
    for (const sql of MIGRATIONS.slice(0, -1)) db.exec(sql);
    const old = { ...fixtureAsk, kind: "cluster-write", target: { command: "helm upgrade fixture ./chart" },
      clusterApproval: { at: 123, via: "page", surface: "client (unattested)", note: null },
      options: [{ id: "confirm-run", label: "Run it now", detail: "", recommended: false }], state: "open", answer: null };
    db.prepare("INSERT INTO tavern_records(kind,id,data) VALUES ('asks',?,?)").run(old.id, JSON.stringify(old));
    db.exec(MIGRATIONS.at(-1)!);
    const row = db.prepare("SELECT data FROM tavern_records WHERE id=?").get(old.id) as { data: string };
    expect(JSON.parse(row.data)).toMatchObject({ state: "withdrawn", answer: null, withdrawnReason: expect.stringMatching(/new ask/i) });
    expect(db.prepare("SELECT text FROM tavern_events WHERE type='ask.withdrawn'").get()).toMatchObject({ text: expect.stringMatching(/new ask/i) });
  } finally { db.close(); }
});
