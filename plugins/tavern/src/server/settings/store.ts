import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { SETTINGS_CATALOG, SETTINGS_TRUST_KEYS, defaultSettings, isSettingKey, memberNameLengthIssue, sameSetting, settingChange, settingKeys,
  type SettingChange, type SettingValue, type Settings } from "../../core/settings.ts";
import type { Database } from "../../store/db.ts";
import { completeSetup, isSetupThread, recordSetupApplied } from "../../store/setup.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import type { historyRow } from "../../core/settings-rpc.ts";
import { z } from "zod";

export class SettingsRefusal extends Error {}
export const staleSettingsReason = "A setting changed since this card opened. Nothing was applied; ask for a fresh change.";
type StoredHistory = Omit<z.output<typeof historyRow>, "before" | "after" | "confirmed" | "migrated" | "additionalChanges"> &
  { before: string; after: string; confirmed: number; migrated: number; additionalChanges: string | null };
import { recordReceipt } from "../receipts.ts";

import type { ReviewedPins } from "../ravens/program.ts";
import { changedPin, type PinReviewFile, type reviewPrograms } from "./programs.ts";

type PendingRow = { id: string; threadId: string | null; at: number; changes: string; messageId: string | null };
const pinDigest = (id: string, files: PinReviewFile[]) => createHash("sha256").update(JSON.stringify([id, files])).digest("hex");
const parseChanges = (value: string) => z.array(settingChange).parse(JSON.parse(value));
const settingVersion = 1;

function migrateLegacy(db: Database, serverDir: string, pluginId: string, apply: (changes: SettingChange[]) => void) {
  if (db.prepare("SELECT 1 FROM settings_migrated").get()) return;
  const filename = join(serverDir, "bb.db");
  const changes: SettingChange[] = [];
  if (statSync(filename, { throwIfNoEntry: false })) {
    // BB has no hidden descriptors or legacy-settings API. Read only this plugin's old values; leave the originals for rollback.
    const legacy = new DatabaseSync(filename, { readOnly: true });
    try {
      const rows = legacy.prepare("SELECT key, value FROM plugin_settings WHERE plugin_id = ?").all(pluginId);
      for (const { key, value } of rows) {
        if (typeof key !== "string" || !isSettingKey(key)) continue;
        if (typeof value !== "string") throw new Error(`Unreadable legacy Tavern setting: ${key}.`);
        const setting = SETTINGS_CATALOG[key];
        const checked = setting.schema.safeParse(JSON.parse(value));
        if (!checked.success) throw new Error(`Invalid legacy Tavern setting ${key}: ${checked.error.issues[0].message}`);
        if (!sameSetting(checked.data, setting.default)) changes.push({ key, before: setting.default, after: checked.data });
      }
    } finally { legacy.close(); }
  }
  db.transaction(() => {
    apply(changes);
    db.prepare("INSERT INTO settings_migrated (id) VALUES (1)").run();
  }).immediate();
}

export function createSettingsStore(bb: BbPluginApi, db: Database, changed: (threadId?: string) => void,
  opened: (threadId: string) => void, now = Date.now,
  programs?: {
    keys: readonly string[];
    prepare(changes: readonly SettingChange[], next: Readonly<Settings>, reviewed?: ReviewedPins): Promise<(() => void) | undefined>;
    review?: ReturnType<typeof reviewPrograms>;
  },
  applied?: (changes: readonly SettingChange[], next: Readonly<Settings>) => void,
) {
  const readOverrides = db.prepare("SELECT key, value FROM settings_values");
  const upsert = db.prepare("INSERT INTO settings_values (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const remove = db.prepare("DELETE FROM settings_values WHERE key = ?");
  const audit = db.prepare(`INSERT INTO settings_history (key, before_value, after_value, at, thread_id, confirmed, migrated, additional_changes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const pendingFields = "id, thread_id AS threadId, at, changes, message_id AS messageId";
  const readPending = db.prepare(`SELECT ${pendingFields} FROM settings_pending WHERE id = ?`);
  const threadPending = db.prepare(`SELECT ${pendingFields} FROM settings_pending WHERE thread_id = ? ORDER BY at, rowid`);
  const allPending = db.prepare(`SELECT ${pendingFields} FROM settings_pending ORDER BY at, rowid`);
  const removePending = db.prepare("DELETE FROM settings_pending WHERE id = ?");
  const rememberDecision = db.prepare("INSERT INTO settings_decided (id, thread_id, keys, state) VALUES (?, ?, ?, ?)");
  const requestApproval = db.prepare("INSERT INTO settings_pending (id, thread_id, at, changes) VALUES (?, ?, ?, ?)");
  const historyFields = "id, key, before_value AS before, after_value AS after, at, thread_id AS threadId, confirmed, migrated, additional_changes AS additionalChanges";
  const readHistory = db.prepare(`SELECT ${historyFields} FROM settings_history WHERE id < ? ORDER BY id DESC LIMIT ?`);
  const latestHistory = db.prepare(`SELECT ${historyFields} FROM settings_history ORDER BY id DESC LIMIT ?`);

  function apply(changes: readonly SettingChange[], threadId: string | null, confirmed: boolean, migrated = false, group = false) {
    const at = now();
    for (const { key, after } of changes) {
      if (!isSettingKey(key)) throw new SettingsRefusal(`Unknown setting: ${key}.`);
      if (sameSetting(after, SETTINGS_CATALOG[key].default)) remove.run(key);
      else upsert.run(key, JSON.stringify(after));
    }
    const [first, ...rest] = changes;
    for (const { key, before, after } of group && first ? [first] : changes) {
      audit.run(key, JSON.stringify(before), JSON.stringify(after), at, threadId, +confirmed, +migrated,
        group && rest.length ? JSON.stringify(rest) : null);
    }
  }

  migrateLegacy(db, bb.server.experimental_dataDir, bb.pluginId, changes => apply(changes, null, false, true));

  const values = defaultSettings();
  function updateValues(changes: readonly SettingChange[]) {
    Object.assign(values, Object.fromEntries(changes.map(({ key, after }) => [key, after])));
  }
  for (const { key, value } of readOverrides.all() as { key: string; value: string }[]) {
    if (isSettingKey(key)) Object.assign(values, { [key]: SETTINGS_CATALOG[key].schema.parse(JSON.parse(value)) });
  }

  const nextValues = (changes: readonly SettingChange[]) =>
    ({ ...values, ...Object.fromEntries(changes.map(({ key, after }) => [key, after])) });
  const isStale = (changes: readonly SettingChange[]) => changes.some(({ key, before, after }) =>
    !isSettingKey(key) || !sameSetting(values[key], before) || !SETTINGS_CATALOG[key].schema.safeParse(after).success) ||
    !!memberNameLengthIssue(nextValues(changes));
  const prepare = (changes: readonly SettingChange[], reviewed?: ReviewedPins) => programs?.prepare(changes, nextValues(changes), reviewed);

  async function inspect(changes: readonly SettingChange[]) {
    const keys = changes.map(change => change.key).filter(key => programs?.keys.includes(key));
    if (keys.length) return programs?.review?.(keys, nextValues(changes));
  }

  async function card({ id, at, threadId, changes: raw }: PendingRow) {
    const changes = parseChanges(raw);
    const snapshot = (await inspect(changes))?.();
    return { id, threadId, at, changes, version: settingVersion, ...(snapshot?.length && {
      files: snapshot.filter(changedPin), pinReview: pinDigest(id, snapshot),
    }) };
  }

  function queue(changes: SettingChange[], threadId: string | null) {
    const id = randomUUID(), at = now();
    db.transaction(() => {
      const pending = allPending.all() as PendingRow[];
      const other = pending.find(row => !threadId || row.threadId !== threadId);
      if (other) {
        const who = other.threadId ? ` from thread ${other.threadId}` : "";
        throw new SettingsRefusal(`A Tavern settings change${who} is waiting for the user to apply or decline it first.`);
      }
      for (const row of pending) withdrawRow(row, at, " · replaced by a newer request");
      requestApproval.run(id, threadId, at, JSON.stringify(changes));
    }).immediate();
    changed(threadId ?? undefined);
    if (threadId) opened(threadId);
    return { id, at };
  }

  function closeCard(pending: PendingRow, state: "applied" | "declined" | "stale" | "withdrawn") {
    if (pending.threadId) rememberDecision.run(pending.id, pending.threadId, JSON.stringify(parseChanges(pending.changes).map(row => row.key)), state);
    removePending.run(pending.id);
  }

  function withdrawRow(pending: PendingRow, at: number, reason = "") {
    closeCard(pending, "withdrawn");
    if (pending.threadId && pending.messageId) recordReceipt(db, { key: `settings:${pending.id}`,
      threadId: pending.threadId, messageId: pending.messageId, at, label: `Settings changes withdrawn${reason}` });
  }

  function withdraw(id: string, threadId: string | null) {
    if (!threadId) throw new SettingsRefusal("Withdraw this change from the agent thread that requested it, or decline it in Tavern.");
    db.transaction(() => {
      const pending = readPending.get(id) as PendingRow | undefined;
      if (!pending) throw new SettingsRefusal("This settings change is no longer pending.");
      if (pending.threadId !== threadId) throw new SettingsRefusal("An agent can withdraw only a settings change requested by its own thread.");
      withdrawRow(pending, now());
    }).immediate();
    changed(threadId);
  }

  async function recheckPins() {
    const current = { ...values };
    const keys = programs?.keys ?? [];
    const files = (await programs?.review?.(keys, current))?.() ?? [];
    const changedKeys = new Set(files.filter(changedPin).map(file => file.key));
    const changes = keys.flatMap(key => isSettingKey(key) && changedKeys.has(key)
      ? [{ key, before: current[key], after: current[key] }] : []);
    if (isStale(changes)) throw new SettingsRefusal("Settings changed during the pin check. Check again.");
    if (!changes.length) return null;
    const { id, at } = queue(changes, null);
    const snapshot = files.filter(file => changedKeys.has(file.key));
    return { id, threadId: null, at, version: settingVersion, changes,
      files: snapshot.filter(changedPin), pinReview: pinDigest(id, snapshot) };
  }

  async function write(entries: Record<string, unknown>, threadId: string | null, expected?: readonly SettingChange[],
    options?: { draft?: boolean; import?: boolean }) {
    const draft = options?.draft;
    const importedByUser = options?.import && threadId === null;
    for (const key of Object.keys(entries)) if (!isSettingKey(key)) throw new SettingsRefusal(`Unknown setting: ${key}.`);
    const changes = settingKeys.flatMap(key => {
      if (!Object.hasOwn(entries, key)) return [];
      const checked = SETTINGS_CATALOG[key].schema.safeParse(entries[key]);
      if (!checked.success) throw new SettingsRefusal(`${key}: ${checked.error.issues[0].message}`);
      return sameSetting(checked.data, values[key]) && !(checked.data && expected === undefined && programs?.keys.includes(key))
        ? [] : [{ key, before: values[key], after: checked.data }];
    });
    const nameIssue = memberNameLengthIssue(nextValues(changes));
    if (nameIssue) throw new SettingsRefusal(`${nameIssue.key}: ${nameIssue.message}`);
    const expectedChanges = draft ? expected?.filter(({ before, after }) => !sameSetting(before, after)) : expected;
    if ((draft && expected && isStale(expected)) || (expectedChanges && (expectedChanges.length !== changes.length || changes.some(next =>
      !expectedChanges.some(was => was.key === next.key && sameSetting(was.before, next.before) && sameSetting(was.after, next.after)))))) {
      throw new SettingsRefusal("Settings changed since the preview. Review them again before saving.");
    }
    if (!changes.length) {
      if (importedByUser && completeSetup(db, "import", now())) changed();
      return { changed: changes, confirmation: null };
    }
    const spendSetting = changes.find(({ key }) => key === "spendCapPerQuestUsd" || key === "costSourcePlugin");
    if (threadId && spendSetting) {
      const label = spendSetting.key === "spendCapPerQuestUsd" ? "spend cap" : "cost source plugin";
      throw new SettingsRefusal(`Only you can change the ${label}. Run this outside an agent thread.`);
    }
    const inSetup = threadId !== null && isSetupThread(db, threadId);
    if (inSetup || (threadId || draft) && changes.some(({ key }) => SETTINGS_TRUST_KEYS.includes(key))) {
      const { id } = queue(changes, threadId);
      return { changed: draft ? [] : changes, confirmation: id };
    }
    const pin = await prepare(changes);
    db.transaction(() => {
      if (isStale(draft && expected ? expected : changes)) throw new SettingsRefusal(draft
        ? "Settings changed while preparing the update. Review and save again."
        : "Settings changed while checking the commands. Save again.");
      pin?.();
      apply(changes, threadId, false, false, !!draft);
      applied?.(changes, nextValues(changes));
      if (importedByUser) completeSetup(db, "import", now());
    }).immediate();
    updateValues(changes);
    changed();
    return { changed: changes, confirmation: null };
  }

  const applying = new Set<string>();
  async function answer(id: string, version: number, approve: boolean, pinReview?: string) {
    const pending = readPending.get(id) as PendingRow | undefined;
    if (!pending || version !== settingVersion || applying.has(id))
      throw new SettingsRefusal("This settings change is no longer pending or is already being applied.");
    const changes = parseChanges(pending.changes);
    applying.add(id);
    try {
      const inspectFiles = approve && !isStale(changes) ? await inspect(changes) : undefined;
      const reviewed = inspectFiles?.();
      const check = (files = inspectFiles?.()) => {
        if ((files?.length || pinReview) && (!files || pinReview !== pinDigest(id, files))) {
          changed(pending.threadId ?? undefined);
          throw new SettingsRefusal("An executable changed since this card was shown. Nothing was applied. Review the refreshed card.");
        }
      };
      let pin: (() => void) | undefined;
      if (approve && !isStale(changes)) {
        check(reviewed);
        const fingerprints = reviewed && new Map(reviewed.flatMap(({ path, after }) => after ? [[path, after] as const] : []));
        try { pin = await prepare(changes, fingerprints); }
        catch (error) { check(); throw error; }
      }
      const stale = db.transaction(() => {
        if (!readPending.get(id)) throw new SettingsRefusal("This settings change is no longer pending.");
        const stale = approve && isStale(changes);
        if (approve && !stale) {
          check();
          pin?.();
          apply(changes, pending.threadId, true, false, pending.threadId === null);
          applied?.(changes, nextValues(changes));
          if (pending.threadId) recordSetupApplied(db, pending.threadId, changes.map(change => change.key));
        }
        closeCard(pending, stale ? "stale" : approve ? "applied" : "declined");
        if (pending.messageId && pending.threadId) recordReceipt(db, { key: `settings:${id}`, threadId: pending.threadId, messageId: pending.messageId, at: now(),
          label: stale ? "Settings changed before this confirmation · nothing applied" : approve ? "Settings changes applied" : "Settings changes declined" });
        return stale;
      }).immediate();
      if (approve && !stale) updateValues(changes);
      changed(pending.threadId ?? undefined);
      return { applied: approve && !stale, stale };
    } finally { applying.delete(id); }
  }

  function history(before?: number) {
    const pageSize = LEDGER_PAGE_SIZE;
    const rows = (before === undefined ? latestHistory.all(pageSize + 1) : readHistory.all(before, pageSize + 1)) as StoredHistory[];
    const next = rows.length > pageSize ? rows[pageSize - 1].id : null;
    return { next, rows: rows.slice(0, pageSize).map(({ additionalChanges, ...row }) => ({
      ...row, before: JSON.parse(row.before) as SettingValue, after: JSON.parse(row.after) as SettingValue,
      confirmed: Boolean(row.confirmed), migrated: Boolean(row.migrated),
      ...(additionalChanges && { additionalChanges: parseChanges(additionalChanges) }),
    })) };
  }

  return {
    read: (): Readonly<Settings> => values,
    write, answer, withdraw, history, recheckPins,
    pending: (threadId?: string) => Promise.all(((threadId ? threadPending.all(threadId) : allPending.all()) as PendingRow[]).map(card)),
  };
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
