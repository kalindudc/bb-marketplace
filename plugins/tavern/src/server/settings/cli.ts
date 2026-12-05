import { cliCommand, PluginCliError, type BbPluginApi, type PluginCliContext } from "@get-bb/plugin-sdk";
import { posix, win32 } from "node:path";
import { z } from "zod";
import { SETTINGS_CATALOG, SETTINGS_SECTIONS, isSettingKey, listSettings, type SettingChange } from "../../core/settings.ts";
import { SettingsRefusal, type SettingsStore } from "./store.ts";
import { exportToml, previewToml } from "./toml.ts";

const success = (value: unknown) => ({ exitCode: 0, stdout: JSON.stringify(value, null, 2) });
const keyArg = [{ name: "key", description: "Key from settings list", required: true }] as const;
const hostOpt = { type: "string", description: "Host containing the file (defaults to your thread host, or BB's primary host)" } as const;

export function settingsCommands(bb: BbPluginApi, store: SettingsStore) {
  async function write(entries: Record<string, unknown>, ctx: PluginCliContext, imported?: SettingChange[]) {
    ctx.signal?.throwIfAborted();
    try { return await store.write(entries, ctx.threadId ?? null, imported, imported && { import: true }); }
    catch (error) {
      if (!(error instanceof SettingsRefusal)) throw error;
      throw new PluginCliError(error.message, { code: "invalid_setting" });
    }
  }

  async function fileTarget(path: string, hostId: string | undefined, ctx: PluginCliContext) {
    const explicitHost = hostId !== undefined;
    if (!hostId && ctx.threadId) {
      const thread = await bb.sdk.threads.get({ threadId: ctx.threadId, signal: ctx.signal });
      if (thread.environmentId) hostId = (await bb.sdk.environments.get({ environmentId: thread.environmentId, signal: ctx.signal })).hostId ?? undefined;
    }
    const host = hostId ?? (await bb.sdk.system.config()).primaryHostId;
    if (!host) throw new PluginCliError("Choose the host containing the file with --host, or use --toml for import and stdout for export.");
    const names = win32.isAbsolute(path) && !posix.isAbsolute(path) || (ctx.cwd && win32.isAbsolute(ctx.cwd) && !posix.isAbsolute(ctx.cwd))
      ? win32 : posix;
    if (!names.isAbsolute(path)) {
      if (explicitHost || !ctx.cwd || !names.isAbsolute(ctx.cwd)) throw new PluginCliError("Use an absolute file path on the selected host.");
      path = names.resolve(ctx.cwd, path);
    }
    return { hostId: host, path };
  }

  return {
    "settings list": cliCommand({
      summary: "List settings, defaults and current values",
      options: { json: { type: "boolean", description: "Return the setting catalog as JSON" },
        detail: { type: "boolean", description: "Include setting keys and full values" } },
      run({ options: { json, detail } }) {
        const rows = listSettings(store.read());
        if (json) return success(rows.map(row => ({ ...row, schema: z.toJSONSchema(SETTINGS_CATALOG[row.key].schema) })));
        return { exitCode: 0, stdout: rows.map(row => detail
          ? `${SETTINGS_SECTIONS[row.section]} · ${row.key} = ${JSON.stringify(row.value)} · ${row.label}`
          : `${SETTINGS_SECTIONS[row.section]} · ${row.label}`).join("\n") };
      },
    }),
    "settings get": cliCommand({
      summary: "Read the current value of a setting",
      positionals: [...keyArg],
      run({ positionals: { key } }) {
        if (!isSettingKey(key)) throw new PluginCliError(`Unknown setting: ${key}.`);
        return success(store.read()[key]);
      },
    }),
    "settings set": cliCommand({
      summary: "Set one or more values; trust changes from agents wait for your confirmation",
      positionals: [{ name: "assignments", description: "key=value pairs", required: true, variadic: true }],
      async run({ positionals: { assignments } }, ctx) {
        const entries = new Map<string, unknown>();
        for (const item of assignments) {
          const at = item.indexOf("=");
          if (at < 1) throw new PluginCliError("Use key=value.");
          const key = item.slice(0, at), raw = item.slice(at + 1);
          if (!isSettingKey(key)) throw new PluginCliError(`Unknown setting: ${key}.`);
          if (entries.has(key)) throw new PluginCliError(`Set ${key} only once per command.`);
          const fallback = SETTINGS_CATALOG[key].default;
          const type = typeof fallback;
          if (Array.isArray(fallback)) {
            try { entries.set(key, JSON.parse(raw)); }
            catch { throw new PluginCliError(`${key} needs a JSON list.`); }
            continue;
          }
          entries.set(key, type === "number" && raw.trim() ? Number(raw)
            : type === "boolean" && /^(true|false)$/.test(raw) ? raw === "true" : raw);
        }
        return success(await write(Object.fromEntries(entries), ctx));
      },
    }),
    "settings reset": cliCommand({
      summary: "Restore a setting's default",
      positionals: [...keyArg],
      async run({ positionals: { key } }, ctx) {
        if (!isSettingKey(key)) throw new PluginCliError(`Unknown setting: ${key}.`);
        return success(await write({ [key]: SETTINGS_CATALOG[key].default }, ctx));
      },
    }),
    "settings withdraw": cliCommand({
      summary: "Withdraw a pending settings change requested by this agent thread",
      positionals: [{ name: "confirmation", description: "Confirmation ID returned by settings set or import", required: true }],
      run({ positionals: { confirmation } }, ctx) {
        ctx.signal?.throwIfAborted();
        try { store.withdraw(confirmation, ctx.threadId ?? null); }
        catch (error) {
          if (!(error instanceof SettingsRefusal)) throw error;
          throw new PluginCliError(error.message, { code: "invalid_setting" });
        }
        return success({ withdrawn: confirmation });
      },
    }),
    "settings export": cliCommand({
      summary: "Export changed settings as TOML",
      options: {
        all: { type: "boolean", description: "Include all settings and label comments" },
        file: { type: "string", description: "Write TOML to this path instead of stdout" },
        host: hostOpt,
        overwrite: { type: "boolean", description: "Replace an existing file" },
      },
      async run({ options }, ctx) {
        const content = exportToml(store.read(), options.all);
        if (!options.file) return { exitCode: 0, stdout: content };
        const target = await fileTarget(options.file, options.host, ctx);
        ctx.signal?.throwIfAborted();
        await bb.sdk.files.write({ ...target, content, contentEncoding: "utf8", mode: 0o600,
          ...(options.overwrite ? {} : { expectedSha256: null }) });
        return { exitCode: 0, stdout: `Exported Tavern settings to ${target.path}.` };
      },
    }),
    "settings import": cliCommand({
      summary: "Preview a TOML import; in setup --apply opens the review card",
      options: {
        file: { type: "string", description: "Read this TOML file" },
        host: hostOpt,
        toml: { type: "string", description: "Read this TOML text instead of a file" },
        apply: { type: "boolean", description: "Save or open a confirmation card for setup and agent trust changes" },
      },
      async run({ options }, ctx) {
        if ((options.file === undefined) === (options.toml === undefined)) throw new PluginCliError("Choose either --file or --toml.");
        let source = options.toml;
        if (source === undefined) {
          const target = await fileTarget(options.file!, options.host, ctx);
          const file = await bb.sdk.files.read({ ...target, signal: ctx.signal });
          source = file.contentEncoding === "base64" ? Buffer.from(file.content, "base64").toString("utf8") : file.content;
        }
        const preview = previewToml(source, store.read());
        if (preview.invalid.length || preview.unknown.length) return { exitCode: 1, stdout: JSON.stringify({ ...preview, applied: false }, null, 2) };
        if (!options.apply) return success({ ...preview, applied: false });
        const result = await write(Object.fromEntries(preview.changed.map(({ key, after }) => [key, after])), ctx, preview.changed);
        return success({ ...preview, applied: result.confirmation === null, confirmation: result.confirmation });
      },
    }),
  };
}
