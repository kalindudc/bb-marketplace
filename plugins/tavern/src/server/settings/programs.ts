import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import type { pinReviewFile } from "../../core/settings-rpc.ts";
import type { Settings } from "../../core/settings.ts";
import type { Database } from "../../store/db.ts";
import { readProbePin } from "../../store/probes.ts";
import type { ForgeService } from "../forges/state.ts";
import { ravenCommandKeys, type RavenPins } from "../ravens/pins.ts";
import { inspectProgram, programRoots, sameFingerprint, type Fingerprint } from "../ravens/program.ts";
import type { NotesCommand } from "./notes-command.ts";

export const programKeys = [...ravenCommandKeys, "forgeProfiles", "outpostProbes", "notesCommand"] as const;
export type PinReviewFile = z.output<typeof pinReviewFile>;
export const changedPin = ({ before, after }: PinReviewFile) => !before || !after || !sameFingerprint(before, after);

export function reviewPrograms(bb: BbPluginApi, db: Database, raven: RavenPins, forge: ForgeService, notes: NotesCommand) {
  type Target = { key: string; path: string; saved?: Fingerprint & { path: string } };
  return async (keys: readonly string[], next: Readonly<Settings>) => {
    const targets: Target[] = [];
    for (const key of ravenCommandKeys) {
      const path = next[key];
      if (keys.includes(key) && path) targets.push({ key, path, saved: raven.read(key) });
    }
    if (keys.includes("notesCommand") && next.notesCommand) {
      targets.push({ key: "notesCommand", path: next.notesCommand, saved: notes.read() });
    }
    if (keys.includes("forgeProfiles")) for (const { id, command, path } of forge.scripts(next)) {
      targets.push({ key: "forgeProfiles", path, saved: forge.readPin(id, command) });
    }
    if (keys.includes("outpostProbes")) for (const { path } of next.outpostProbes) {
      const file = String(path);
      targets.push({ key: "outpostProbes", path: file, saved: readProbePin(db, file) });
    }
    const roots = targets.length ? await programRoots(bb) : [];
    const inspect = (): PinReviewFile[] => targets.map(({ key, path, saved }) => {
      const before = saved?.path === path ? { sha256: saved.sha256, mode: saved.mode } : null;
      try { return { key, path, before, after: inspectProgram(path, roots) }; }
      catch (error) {
        return { key, path, before, after: null, problem: error instanceof Error ? error.message : "Could not inspect the executable." };
      }
    });
    return inspect;
  };
}

export function pinnedProgramPaths(db: Database) {
  return db.prepare<[], string>("SELECT path FROM probe_pins UNION SELECT path FROM raven_pins UNION SELECT path FROM forge_pins UNION SELECT path FROM notes_pin").pluck().all();
}
