import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { SettingChange, Settings } from "../../core/settings.ts";
import type { Database } from "../../store/db.ts";
import { SettingsRefusal } from "../settings/store.ts";
import { inspectProgram, runProgram } from "./program.ts";
import { limits } from "./settings.ts";

export const ravenCommandKeys = ["ravenSource", "ravenReply", "ravenAck"] as const;
export type RavenCommandKey = typeof ravenCommandKeys[number];
type Pin = { path: string; sha256: string; mode: number; structured: number };
const same = (a: Pick<Pin, "mode" | "sha256">, b: Pick<Pin, "mode" | "sha256">) => a.mode === b.mode && a.sha256 === b.sha256;

export function ravenPins(bb: BbPluginApi, db: Database) {
  async function roots() {
    const [projects, environments] = await Promise.all([bb.sdk.projects.list(), bb.sdk.environments.list()]);
    return [join(bb.server.experimental_dataDir, "thread-storage"), join(bb.server.experimental_dataDir, "plugins"),
      ...projects.flatMap(project => project.sources.map(source => source.path)),
      ...environments.flatMap(environment => environment.path ? [environment.path] : [])];
  }
  const read = (key: RavenCommandKey) => db.prepare<[string], Pin>("SELECT path, sha256, mode, structured FROM raven_pins WHERE key = ?").get(key);
  return {
    async prepare(changes: readonly SettingChange[], next: Readonly<Settings>) {
      const touched = ravenCommandKeys.filter(key => changes.some(change => change.key === key));
      if (!touched.length) return;
      try {
        const blocked = await roots();
        const pending = await Promise.all(touched.map(async key => {
          const path = next[key];
          if (!path) return { key };
          const fingerprint = inspectProgram(path, blocked);
          const help = await runProgram(path, limits(next), { help: true });
          if (!same(fingerprint, inspectProgram(path, blocked))) throw new Error("Raven command changed during its help check.");
          return { key, pin: { path, ...fingerprint, structured: +(key === "ravenReply" && help.split(/\r?\n/).includes("tavern-raven-reply: json")) } };
        }));
        return () => {
          for (const { key, pin } of pending) {
            if (pin) db.prepare("INSERT OR REPLACE INTO raven_pins VALUES (?, ?, ?, ?, ?)").run(key, pin.path, pin.sha256, pin.mode, pin.structured);
            else db.prepare("DELETE FROM raven_pins WHERE key = ?").run(key);
          }
        };
      } catch (error) {
        throw new SettingsRefusal(error instanceof Error ? error.message : "Raven command could not be pinned.");
      }
    },
    async run(key: RavenCommandKey, settings: () => Readonly<Settings>, invoke: (pin: Pin, current: Readonly<Settings>) => Promise<string>) {
      const before = read(key);
      const blocked = await roots();
      const current = settings(), pin = read(key);
      if (!pin || !before || pin.path !== current[key] || before.path !== pin.path || !same(before, pin)) {
        throw new Error("Raven command is not pinned; save the setting again to re-pin.");
      }
      let valid = false;
      try { valid = same(pin, inspectProgram(pin.path, blocked)); } catch { /* Refuse changed paths as well as changed content. */ }
      if (!valid) throw new Error("Raven command changed since it was pinned; save the setting again to re-pin.");
      return invoke(pin, current);
    },
  };
}
export type RavenPins = ReturnType<typeof ravenPins>;
