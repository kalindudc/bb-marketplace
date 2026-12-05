import { homedir } from "node:os";
import { sep } from "node:path";
import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { listSettings, sameSetting } from "../../core/settings.ts";
import { pendingSettingsTag, settingsRpc, settingsTag } from "../../core/settings-rpc.ts";
import { transcriptTag } from "../../core/thread-rpc.ts";
import { SETUP_TAG } from "../../core/setup-rpc.ts";
import { SettingsRefusal, staleSettingsReason, type SettingsStore } from "./store.ts";
import type { DecisionNotices } from "../decisions.ts";
import { exportToml, previewToml } from "./toml.ts";

export const settingsChanged = (bb: BbPluginApi, threadId?: string) =>
  bb.rpc.experimental_invalidate([settingsTag, SETUP_TAG, pendingSettingsTag(),
    ...(threadId ? [pendingSettingsTag(threadId), transcriptTag(threadId)] : [])]);

function settingsCard({ at, ...row }: Awaited<ReturnType<SettingsStore["pending"]>>[number]) {
  const home = homedir();
  const homeDir = home.endsWith(sep) ? home : home + sep;
  const isHomePath = (value: unknown) => typeof value === "string" && (value === home || value.startsWith(homeDir));
  return { ...row, createdAt: at,
    ...(row.changes.some(({ before, after }) => isHomePath(before) || isHomePath(after)) && { homeDir }) };
}

export async function pendingSettings(store: SettingsStore, threadId?: string) {
  return (await store.pending(threadId)).map(settingsCard);
}

export function registerSettingsRpc(bb: BbPluginApi, store: SettingsStore, notices: DecisionNotices) {
  bb.rpc.register(settingsRpc, {
    "settings.list": () => listSettings(store.read()),
    "settings.export": ({ all }) => exportToml(store.read(), all),
    "settings.preview": ({ toml }) => previewToml(toml, store.read()),
    "settings.history": ({ before }) => store.history(before),
    "settings.pending": ({ threadId }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return pendingSettings(store, threadId);
    },
    "settings.write": ({ key, value, before }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return asConflict(() => store.write({ [key]: value }, null, sameSetting(before, value) ? [] : [{ key, before, after: value }]));
    },
    "settings.writeDraft": ({ changes }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return asConflict(() => {
        const entries = Object.fromEntries(changes.map(({ key, after }) => [key, after]));
        if (Object.keys(entries).length !== changes.length) throw new SettingsRefusal("A setting appears twice in the draft.");
        return store.write(entries, null, changes, { draft: true });
      });
    },
    "settings.import": ({ toml, expected }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return asConflict(() => {
        const preview = previewToml(toml, store.read());
        if (preview.unknown.length || preview.invalid.length) throw new SettingsRefusal("Fix the unknown or invalid keys before applying.");
        return store.write(Object.fromEntries(preview.changed.map(row => [row.key, row.after])), null, expected, { import: true });
      });
    },
    "settings.recheckPins": (_, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return asConflict(async () => {
        const card = await store.recheckPins();
        return card && settingsCard(card);
      });
    },
    "settings.answer": ({ id, version, pinReview, answer }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return asConflict(async () => {
        const { applied, stale } = await store.answer(id, version, answer.action === "approve", pinReview);
        await notices.settingsOutcome(id);
        if (stale) throw new SettingsRefusal(staleSettingsReason);
        return { applied };
      });
    },
  });
}

function clientOnly(kind: string) {
  if (kind !== "client") throw new experimental_PluginRpcRefusal({
    code: "forbidden", message: "Use the Tavern client to change or confirm settings here. Agents can use bb tavern settings.",
  });
}

async function asConflict<T>(run: () => T | Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    if (!(error instanceof SettingsRefusal)) throw error;
    throw new experimental_PluginRpcRefusal({ code: "conflict", message: error.message });
  }
}
