import { matchingOutposts, parseCharter, type Charter } from "../core/charter.ts";
import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";

export function readCharter(db: Database, questId: QuestId): Charter {
  const row = db.prepare<[QuestId], { mandate: string; raw: string | null }>(
    "SELECT mandate, outpost_charter AS raw FROM quests WHERE quest_id = ? AND kind = 'outpost'",
  ).get(questId);
  if (!row) throw new Error("Choose an outpost.");
  return row.raw ? parseCharter(JSON.parse(row.raw)) : { instructions: row.mandate, paths: [], links: [], projects: [], probes: [] };
}

export function writeCharter(db: Database, questId: QuestId, charter: Charter) {
  db.prepare("UPDATE quests SET outpost_charter = ? WHERE quest_id = ? AND kind = 'outpost' AND retired_at IS NULL")
    .run(JSON.stringify(charter), questId);
  db.prepare("DELETE FROM probe_skips WHERE quest_id = ? AND path NOT IN (SELECT value FROM json_each(?))")
    .run(questId, JSON.stringify(charter.probes));
}

export function ravenOutpostLookup(db: Database) {
  const rows = db.prepare<[], { questId: QuestId; raw: string }>(`
    SELECT quest_id AS questId, outpost_charter AS raw FROM quests
    WHERE kind = 'outpost' AND retired_at IS NULL AND outpost_charter IS NOT NULL
  `).all().map(({ questId, raw }) => ({ questId, charter: parseCharter(JSON.parse(raw)) }));
  return (raven: { line: string; link: string | null; links: readonly string[] }) => {
    if (!rows.length) return [];
    const words = raven.line.split(/\s+/).map(word => word.replace(/^[`("'<>]+|[`)"'<>.,]+$/g, ""));
    const subjects = [
      ...raven.links.map(link => ({ link })),
      ...(raven.link ? [{ link: raven.link }] : []),
      ...words.filter(word => /[/.]/.test(word)).map(word => ({ link: word, path: word })),
    ];
    return [...new Set(subjects.flatMap(subject => matchingOutposts(rows, subject)))];
  };
}

export type ProbePin = { path: string; sha256: string; mode: number };

export function readProbePin(db: Database, path: string) {
  return db.prepare<[string], ProbePin>("SELECT path, sha256, mode FROM probe_pins WHERE path = ?").get(path);
}

export function replaceProbePins(db: Database, pins: readonly ProbePin[]) {
  db.prepare("DELETE FROM probe_pins").run();
  const insert = db.prepare("INSERT INTO probe_pins VALUES (@path, @sha256, @mode)");
  const clearSkip = db.prepare("DELETE FROM probe_skips WHERE path = ?");
  for (const pin of pins) {
    insert.run(pin);
    clearSkip.run(pin.path);
  }
}

export type ProbeStatus = "ok" | "warn" | "fail";

export function recordProbe(db: Database, questId: QuestId, path: string, at: number,
  observed: ProbeStatus | null, summary: string, failureRuns: number) {
  const previous = db.prepare<[QuestId, string], { status: ProbeStatus; failures: number }>(`
    SELECT status, failures FROM probe_results WHERE quest_id = ? AND path = ? ORDER BY id DESC LIMIT 1
  `).get(questId, path);
  const before = previous?.status ?? "ok";
  const failures = observed === null ? (previous?.failures ?? 0) + 1 : 0;
  const status = observed ?? (failures >= failureRuns ? "fail" : before);
  const { lastInsertRowid } = db.prepare(`
    INSERT INTO probe_results (quest_id, path, at, observed, status, failures, summary) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(questId, path, at, observed, status, failures, summary);
  return { id: lastInsertRowid, before, status };
}
