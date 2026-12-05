import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import { wakeEventBytes } from "../agents/wake.ts";
import type { Charter } from "../core/charter.ts";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { cleanRavenText } from "../core/raven.ts";
import { sameSetting, type SettingChange, type Settings } from "../core/settings.ts";
import { TAVERN, type PluginIdentity } from "../plugin-id.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { enqueueWake } from "../store/outbox.ts";
import { deliveryHeld } from "../store/pause.ts";
import { readCharter, readProbePin, recordProbe, replaceProbePins, type ProbePin, type ProbeStatus } from "../store/probes.ts";
import { readQuest } from "../store/quests.ts";
import { readSpendHold } from "../store/spend.ts";
import { cancelWakes, insertWake } from "../store/wakes.ts";
import { inspectProgram, inspectReviewedProgram, programRoots, runProgram, type ReviewedPins } from "./ravens/program.ts";
import { limits } from "./ravens/settings.ts";
import { SettingsRefusal } from "./settings/store.ts";

const wire = z.strictObject({ v: z.literal(1), status: z.enum(["ok", "warn", "fail"]), summary: z.string() });
const same = (a: Pick<ProbePin, "sha256" | "mode">, b: Pick<ProbePin, "sha256" | "mode">) => a.sha256 === b.sha256 && a.mode === b.mode;
function quoted(text: string, bytes: number) {
  const full = JSON.stringify(text);
  if (Buffer.byteLength(full) <= bytes) return full;
  if (bytes < 5) return '""';
  let remaining = bytes - 5;
  let prefix = "";
  for (const char of text) {
    remaining -= Buffer.byteLength(JSON.stringify(char)) - 2;
    if (remaining < 0) break;
    prefix += char;
  }
  return JSON.stringify(prefix + "…");
}

export const probeTick = "probe:";
export const probeInterval = (config: Readonly<Settings>) => config.probeIntervalMinutes * 60_000;
const configured = (config: Readonly<Settings>) => config.outpostProbes.map(row => String(row.path));

export function approvedProbe(db: Database, config: Readonly<Settings>, path: string) {
  return configured(config).includes(path) && !!readProbePin(db, path);
}

export function checkCharterProbes(db: Database, charter: Charter, config: Readonly<Settings>) {
  for (const path of charter.probes) {
    if (!approvedProbe(db, config, path)) {
      throw new Error(`Approve the probe ${JSON.stringify(path)} in Settings before assigning it to an outpost.`);
    }
  }
}

export function scheduleProbes(db: Database, questId: QuestId, threadId: ThreadId, charter: Charter, config: Readonly<Settings>, at: number) {
  const id = db.prepare<[QuestId], string>("SELECT id FROM wakes WHERE quest_id = ? AND id LIKE 'probe:%' AND state = 'scheduled'").pluck().get(questId);
  if (!charter.probes.length) {
    if (id) cancelWakes(db, { id }, "no probes in charter", at);
    return;
  }
  if (id) return;
  const intervalMs = probeInterval(config);
  insertWake(db, { questId, ownerThreadId: null }, probeTick + randomUUID(), { kind: "tick", intervalMs,
    nextAt: at + intervalMs, remaining: null, deadline: null, condition: null, note: "Outpost probes" }, threadId, at, config);
}

export function createProbes(bb: BbPluginApi, db: Database, settings: () => Readonly<Settings>, now = Date.now,
  identity: PluginIdentity = TAVERN) {
  const runnable = (questId: QuestId) => !deliveryHeld(db, questId) && !readSpendHold(db, questId) && readQuest(db, questId)?.state === "open";
  const active = new Map<QuestId, AbortController>();
  return {
    async prepare(changes: readonly SettingChange[], next: Readonly<Settings>, reviewed?: ReviewedPins) {
      const change = changes.find(({ key }) => key === "outpostProbes");
      if (!change) return;
      try {
        const paths = configured(next);
        const retained = reviewed || sameSetting(change.before, change.after) ? [] : configured(settings());
        let blocked: string[] | undefined;
        const pins: ProbePin[] = [];
        for (const path of paths) {
          const existing = retained.includes(path) && readProbePin(db, path);
          if (existing) { pins.push(existing); continue; }
          blocked ??= await programRoots(bb);
          const fingerprint = inspectReviewedProgram(path, blocked, reviewed);
          const help = await runProgram(path, limits(next), { namespace: "PROBE_", help: true });
          if (!help.split(/\r?\n/).includes("tavern-probe: 1")) throw new Error("Probe --help must print tavern-probe: 1.");
          if (!same(fingerprint, inspectProgram(path, blocked))) throw new Error("Probe changed during its help check.");
          pins.push({ path, ...fingerprint });
        }
        return () => replaceProbePins(db, pins);
      } catch (error) {
        throw new SettingsRefusal(error instanceof Error ? error.message : "Probe could not be pinned.");
      }
    },
    stopHeld() {
      for (const [questId, controller] of active) if (!runnable(questId)) controller.abort();
    },
    async run(questId: QuestId, signal?: AbortSignal) {
      if (!runnable(questId) || signal?.aborted || active.has(questId)) return;
      const controller = new AbortController();
      const abort = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      active.set(questId, controller);
      try {
        const paths = readCharter(db, questId).probes;
        let blocked: string[] | undefined;
        for (const path of paths) {
          const current = () => {
            if (abort.aborted || !runnable(questId) || !readCharter(db, questId).probes.includes(path)) return false;
            if (configured(settings()).includes(path) && readProbePin(db, path)) return true;
            db.transaction(() => {
              if (db.prepare("INSERT OR IGNORE INTO probe_skips VALUES (?, ?)").run(questId, path).changes) {
                appendHistory(db, { questId, at: now(), kind: "probe-skipped", detail: { path, reason: "probe not approved, skipped" } });
              }
            }).immediate();
            return false;
          };
          if (!current()) continue;
          const before = readProbePin(db, path);
          let observed: ProbeStatus | null = null;
          let summary: string;
          try {
            blocked ??= await programRoots(bb);
            if (!current()) continue;
            const pin = readProbePin(db, path);
            let inspected: ReturnType<typeof inspectProgram> | undefined;
            try { inspected = inspectProgram(path, blocked); } catch { /* An unreadable or unsafe file cannot run. */ }
            if (!before || !pin || !same(before, pin) || !inspected || !same(pin, inspected)) {
              throw new Error("Probe changed since it was pinned. Review it, then use Re-check pins in Tavern Settings or run bb tavern settings set outpostProbes='<approved JSON list>'.");
            }
            const output = (await runProgram(path, limits(settings()), { namespace: "PROBE_", signal: abort })).replace(/\r?\n$/, "");
            const result = /[\r\n]/.test(output) ? undefined : wire.safeParse(JSON.parse(output));
            if (!result?.success) throw new Error("Probe did not return one v1 status line.");
            observed = result.data.status;
            summary = cleanRavenText(result.data.summary);
          } catch (error) {
            summary = error instanceof SyntaxError ? "Probe did not return one v1 status line."
              : error instanceof Error ? error.message : "Probe failed.";
          }
          if (!current()) continue;
          db.transaction(() => {
            const at = now();
            const { id, before, status } = recordProbe(db, questId, path, at, observed, summary, settings().probeFailureRuns);
            if (before === status) return;
            const header = `Outpost probe changed from ${before} to ${status} (unverified, approves nothing): `;
            const bytes = wakeEventBytes(identity, questId, settings().wakeBytes) - Buffer.byteLength(header);
            const source = quoted(basename(path), Math.floor(bytes / 2));
            const quote = quoted(summary, bytes - Buffer.byteLength(source) - 2);
            enqueueWake(db, { id: `probe-result:${id}`, questId, kind: "probe-change", event: `${header}${source}: ${quote}` }, at);
          }).immediate();
        }
      } finally {
        active.delete(questId);
      }
    },
  };
}
