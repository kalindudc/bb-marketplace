// @vitest-environment node
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../../src/server/settings/store";
import { MIGRATIONS } from "../../src/server/migrations";
import { exportToml, previewToml } from "../../src/server/settings/toml";
import { sealBundle } from "../../src/server/backup/codec";
import { fileHash } from "../../src/server/settings/files";
import { fixture } from "./helpers";

function settings() {
  const db = new Database(":memory:");
  for (const sql of MIGRATIONS) db.exec(sql);
  return new SettingsStore(db);
}
it.each([
  { list: ["production"], expected: ["production", "cluster-write"], legacy: true, marker: "" },
  { list: [], expected: [], legacy: true, marker: "" },
  { list: ["production"], expected: ["production", "cluster-write"], legacy: true, marker: "tavern_settings_format = 1\n" },
  { list: ["production"], expected: ["production"], legacy: false, marker: "tavern_settings_format = 1\n" },
])("restores backup Settings using the bundle schema (legacy=$legacy, list=$list)", async ({ list, expected, legacy, marker }) => {
  const { backup, settings } = fixture();
  const migrations = (legacy ? MIGRATIONS.slice(0, -1) : MIGRATIONS).map(fileHash);
  const bundle = sealBundle({ format: "tavern-backup/1", tavernVersion: "test", createdAt: 0, schemaVersion: migrations.length, migrations,
    machine: { hostname: "fixture", platform: "test", arch: "test" }, parts: ["settings"], counts: { classes: 0, characters: 0, records: null }, projects: [], problems: [] },
    [{ path: "settings.toml", kind: "settings", effective: false, source: "global", projectId: null, id: null,
      text: `${marker}[keepers]\nalways_ask = ${JSON.stringify(list)}\n` }]);
  const from = { bundle: JSON.stringify(bundle) };
  const preview = await backup.restore({ from, apply: false });
  expect(preview.code).toBe("preview");
  if (!expected.includes("cluster-write")) expect(preview.settings.changes).toContainEqual(expect.objectContaining({ notice: expect.stringContaining("Keepers can approve cluster writes") }));
  expect((await backup.restore({ from, apply: true, previewHash: preview.previewHash })).code).toBe("applied");
  expect(settings.read().keepers.alwaysAsk).toEqual(expected);
});

describe("backup retention setting", () => {
  it("defaults to fourteen and remains a user setting", () => {
    const store = settings();
    expect(store.read().data.backupKeep).toBe(14);
    expect(store.snapshot().rows.some(row => String(row.key) === "backupKeep")).toBe(false);
  });
  it("round trips backup_keep through the ordinary settings transfer", () => {
    const store = settings();
    store.update({ revision: 0, patch: { data: { backupKeep: 0 } }, why: "Keep every backup" });
    const toml = exportToml(store.snapshot());
    expect(toml).toContain("backup_keep = 0");
    const preview = previewToml(toml, settings().snapshot());
    expect(preview.problems).toEqual([]);
    expect(preview.user.data?.backupKeep).toBe(0);
  });
  it("refuses values outside the documented range with their line", () => {
    const preview = previewToml("[data]\nbackup_keep = 366\n", settings().snapshot());
    expect(preview.problems).toMatchObject([{ line: 2, key: "data.backup_keep", allowed: "0 to 365" }]);
  });
});
