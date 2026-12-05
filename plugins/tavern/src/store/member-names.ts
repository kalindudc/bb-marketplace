import type { NamePool } from "../core/names.ts";
import { memberNameList, type memberNameKeys, type Settings } from "../core/settings.ts";
import type { Database } from "./db.ts";

type NameKey = (typeof memberNameKeys)[keyof typeof memberNameKeys];

export function configuredNamePool(db: Database, settings: Readonly<Settings>, key: NameKey): NamePool {
  const names = settings[key];
  return {
    names,
    excludedNumbers() {
      // A removed literal such as "Brook 2" must not come back as a suffix of "Brook".
      const rows = db.prepare<[NameKey, NameKey], { names: string }>(`
        SELECT before_value AS names FROM settings_history WHERE key = ?
        UNION ALL
        SELECT json_extract(edit.value, '$.before') FROM settings_history, json_each(additional_changes) AS edit
        WHERE json_extract(edit.value, '$.key') = ?
      `).all(key, key);
      const excluded = new Set<string>();
      for (const row of rows) {
        for (const name of memberNameList.parse(JSON.parse(row.names))) {
          if (/ \d+$/.test(name)) excluded.add(name.toLowerCase());
        }
      }
      for (const name of names) excluded.delete(name.toLowerCase());
      return excluded;
    },
  };
}
