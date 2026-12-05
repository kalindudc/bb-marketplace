import { parse, stringify } from "smol-toml";
import { SETTINGS_CATALOG, SETTINGS_SECTIONS, isSettingKey, listSettings, memberNameKeys, memberNameLengthIssue, sameSetting, settingKeys,
  type SettingKey, type Settings, type SettingsPreview } from "../../core/settings.ts";

const nameKeys = Object.entries(memberNameKeys);
const tomlNameKeys = new Map<string, string>(nameKeys.map(([role, key]) => [key, role]));

export function exportToml(settings: Settings, all = false): string {
  const rows = listSettings(settings);
  const tables = Object.keys(SETTINGS_SECTIONS).flatMap(section => {
    const entries = rows.filter(row => row.section === section && (all || !sameSetting(row.value, row.default)));
    const keyOf = (key: string) => key === "forgeProfiles" ? "profiles" : tomlNameKeys.get(key) ?? key;
    if (!entries.length) return [];
    const arrayOfTables = ({ value }: typeof entries[number]) => Array.isArray(value) && value.length > 0 && typeof value[0] === "object";
    const scalar = entries.filter(row => !arrayOfTables(row));
    const lists = entries.filter(arrayOfTables);
    return [[`[${section}]`, ...scalar.map(row => (all ? `# ${row.label}\n` : "") +
      stringify({ [keyOf(row.key)]: row.value }).trimEnd()), ...lists.map(row =>
      (all ? `# ${row.label}\n` : "") + stringify({ [section]: { [keyOf(row.key)]: row.value } }).trimEnd())].join("\n")];
  });
  return "# Tavern settings\n" + tables.map(table => `\n${table}\n`).join("");
}

const aliases: Readonly<Record<string, SettingKey>> = Object.fromEntries([
  ...nameKeys.map(([role, key]) => [`names.${role}`, key]),
  ["forges.profiles", "forgeProfiles"], ["keepers.always_ask", "alwaysAsk"], ["keepers.alwaysAsk", "alwaysAsk"],
  ...settingKeys.flatMap((key) => {
    const match = /^(keeper|ranger|smith|warden|wanderer)(Model|Reasoning)$/.exec(key);
    return match ? [[`classes.${match[1]}.${match[2].toLowerCase()}`, key]] : [];
  }),
]);

function resolvePath(path: string[]): SettingKey | undefined {
  const dotted = path.join(".");
  if (path.length === 2 && isSettingKey(path[1]) && SETTINGS_CATALOG[path[1]].section === path[0]) return path[1];
  if (Object.hasOwn(aliases, dotted)) return aliases[dotted];
}

export function previewToml(source: string, settings: Settings): SettingsPreview {
  const preview: SettingsPreview = { changed: [], unchanged: [], unknown: [], invalid: [] };
  let parsed: Record<string, unknown>;
  try { parsed = parse(source); }
  catch (error) {
    preview.invalid.push({ key: "", message: error instanceof Error ? error.message : String(error) });
    return preview;
  }

  const seen = new Set<SettingKey>();
  function visit(value: unknown, path: string[]) {
    const name = path.join(".");
    if (path.length === 1 && name === "tavern_settings_format") {
      if (value !== 1) preview.invalid.push({ key: name, message: "Unsupported Tavern settings format." });
      return;
    }
    const key = resolvePath(path);
    if (key !== undefined) {
      if (seen.has(key)) { preview.invalid.push({ key: name, message: `More than one value for ${key}.` }); return; }
      seen.add(key);
      const input = key === "alwaysAsk" && path[0] === "keepers" && Array.isArray(value) && value.every(item => typeof item === "string")
        ? [...new Set(value.map(item => item === "sends-as-you" ? "send" : item === "cluster-write" ? "production" : item))].join(", ")
        : value;
      const checked = SETTINGS_CATALOG[key].schema.safeParse(input);
      if (!checked.success) preview.invalid.push({ key: name, message: checked.error.issues[0].message });
      else if (sameSetting(settings[key], checked.data)) preview.unchanged.push(key);
      else preview.changed.push({ key, before: settings[key], after: checked.data });
      return;
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === null || Object.getPrototypeOf(value) === Object.prototype)) {
      const fields = Object.entries(value);
      if (fields.length || (path.length === 1 && Object.hasOwn(SETTINGS_SECTIONS, path[0]))) {
        for (const [key, item] of fields) visit(item, [...path, key]);
        return;
      }
    }
    preview.unknown.push(name);
  }
  for (const [name, value] of Object.entries(parsed)) visit(value, [name]);
  const nameIssue = memberNameLengthIssue({ ...settings, ...Object.fromEntries(preview.changed.map(({ key, after }) => [key, after])) });
  if (nameIssue) preview.invalid.push({ key: `names.${nameIssue.role}`, message: nameIssue.message });
  return preview;
}
