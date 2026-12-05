import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { SettingChange, Settings } from "../../core/settings.ts";
import type { Database } from "../../store/db.ts";
import { inspectProgram, inspectReviewedProgram, programRoots, runProgram, sameFingerprint,
  type Fingerprint, type ReviewedPins } from "../ravens/program.ts";
import { SettingsRefusal } from "./store.ts";

type Pin = Fingerprint & { path: string };
const namespace = "NOTES_";
const limits = (settings: Readonly<Settings>) => ({
  commandTimeoutMs: settings.notesCommandTimeoutSeconds * 1000,
  outputBytes: settings.notesCommandOutputBytes,
  stderrBytes: Math.min(settings.ravenStderrBytes, settings.notesCommandOutputBytes),
});

export function notesCommand(bb: BbPluginApi, db: Database) {
  const read = () => db.prepare<[], Pin>("SELECT path, sha256, mode FROM notes_pin WHERE id = 1").get();
  return {
    read,
    async prepare(changes: readonly SettingChange[], next: Readonly<Settings>, reviewed?: ReviewedPins) {
      if (!changes.some(({ key }) => key === "notesCommand")) return;
      const path = next.notesCommand;
      if (!path) return () => { db.prepare("DELETE FROM notes_pin").run(); };
      try {
        const roots = await programRoots(bb);
        const pin = inspectReviewedProgram(path, roots, reviewed);
        const help = await runProgram(path, limits(next), { help: true, namespace });
        if (!help.split(/\r?\n/).includes("tavern-notes: 1")) throw new Error("Notes command --help must print the line tavern-notes: 1.");
        if (!sameFingerprint(pin, inspectProgram(path, roots))) throw new Error("Notes command changed during its help check.");
        return () => { db.prepare("INSERT OR REPLACE INTO notes_pin VALUES (1, ?, ?, ?)").run(path, pin.sha256, pin.mode); };
      } catch (error) {
        throw new SettingsRefusal(error instanceof Error ? error.message : "Notes command could not be pinned.");
      }
    },
    async run(path: string, settings: () => Readonly<Settings>, text: string, op: string, signal?: AbortSignal) {
      const roots = await programRoots(bb);
      const pin = read(), current = settings();
      if (!pin || pin.path !== path || current.notesCommand !== path) throw new Error("Notes command is not pinned; save the setting again to re-pin.");
      let valid = false;
      try { valid = sameFingerprint(pin, inspectProgram(path, roots)); } catch { /* Changed or removed executables cannot run. */ }
      if (!valid) throw new Error("Notes command changed since it was pinned; save the setting again to re-pin.");
      return runProgram(path, limits(current), { text, namespace, signal, env: { VERSION: "1", OPERATION: op } });
    },
  };
}

export type NotesCommand = ReturnType<typeof notesCommand>;
