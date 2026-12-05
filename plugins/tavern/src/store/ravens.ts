import { randomInt, randomUUID } from "node:crypto";
import type { QuestId } from "../core/ids.ts";
import { RAVEN_ID_CHARS, ravenId } from "../core/raven.ts";
import type { Database } from "./db.ts";

export type RavenFacts = {
  origin: "reader" | "bb message" | "CLI"; author: string | null; typed: boolean; at: number;
  link: string | null; thread: string | null; links: string[];
};
export type Raven = RavenFacts & {
  id: string; source: string; itemId: string; arrivedAt: number; line: string; questId: QuestId | null;
  outcome: "routed" | "set aside" | "waiting" | null; reason: string | null;
};

const columns = "raven_id AS id, source, item_id AS itemId, arrived_at AS arrivedAt, quest_id AS questId, line, outcome, reason, facts";
type Row = Pick<Raven, "id" | "source" | "itemId" | "arrivedAt" | "questId" | "line" | "outcome" | "reason"> & { facts: string };
function decode({ facts, ...row }: Row): Raven {
  return { ...row, ...JSON.parse(facts) as RavenFacts };
}
export function readRaven(db: Database, id: string) {
  const row = db.prepare<[string], Row>(`SELECT ${columns} FROM ravens WHERE raven_id = ?`).get(id);
  return row && decode(row);
}
export function waitingRavens(db: Database) {
  return db.prepare<[], Row>(`SELECT ${columns} FROM ravens WHERE outcome = 'waiting' ORDER BY rowid`).all().map(decode);
}
const pending = "raven_id IS NOT NULL AND (outcome IS NULL OR outcome = 'waiting')";
export const ravenPending = (raven: Raven | undefined): raven is Raven =>
  !!raven && (raven.outcome === null || raven.outcome === "waiting");

export function pendingRavens(db: Database, offset: number, size: number) {
  return db.prepare<[number, number], Row>(`SELECT ${columns} FROM ravens WHERE ${pending} ORDER BY rowid LIMIT ? OFFSET ?`).all(size, offset).map(decode);
}

const overdueReader = `source = ? AND arrived_at <= ? AND (outcome IS NULL OR outcome = 'waiting')
  AND json_extract(facts, '$.thread') IS NOT NULL`;

export function hasOverdueReaderRavens(db: Database, source: string, at: number) {
  return db.prepare(`SELECT 1 FROM ravens WHERE ${overdueReader} LIMIT 1`).get(source, at) !== undefined;
}

export function readerRavensWaitingSince(db: Database, source: string, at: number, state: string) {
  return db.prepare<[string, number, string], Row>(`SELECT ${columns} FROM ravens WHERE ${overdueReader}
    AND NOT EXISTS (SELECT 1 FROM raven_notices WHERE raven_id = ravens.raven_id AND state = ?)
    ORDER BY arrived_at`).all(source, at, state).map(decode);
}

export function countPendingRavens(db: Database) {
  return db.prepare<[], number>(`SELECT count(*) FROM ravens WHERE ${pending}`).pluck().get()!;
}

export function newestRaven(db: Database, questId: QuestId, source: string) {
  const row = db.prepare<[QuestId, string], Row>(`SELECT ${columns} FROM ravens WHERE quest_id = ? AND source = ? AND outcome = 'routed'
    AND json_extract(facts, '$.thread') IS NOT NULL ORDER BY rowid DESC LIMIT 1`).get(questId, source);
  return row && decode(row);
}

export function foundingRaven(db: Database, questId: QuestId) {
  const id = db.prepare<[QuestId], string | null>(`SELECT json_extract(detail, '$.ravenId')
    FROM history WHERE quest_id = ? AND kind = 'quest-started' ORDER BY id LIMIT 1`).pluck().get(questId);
  return id ? readRaven(db, id) : undefined;
}

export function insertRaven(db: Database, source: string, itemId: string | undefined, line: string, facts: RavenFacts, arrivedAt: number) {
  const insert = db.prepare(`INSERT INTO ravens (raven_id, source, item_id, line, facts, arrived_at, outcome)
    VALUES (?, ?, ?, ?, ?, ?, 'waiting') ON CONFLICT(raven_id) DO NOTHING`);
  let id: string;
  do {
    id = Array.from({ length: 4 }, () => RAVEN_ID_CHARS[randomInt(RAVEN_ID_CHARS.length)]).join("");
  } while (!ravenId.test(id) || !insert.run(id, source, itemId ?? randomUUID(), line, JSON.stringify(facts), arrivedAt).changes);
  return readRaven(db, id)!;
}
export function routeRaven(db: Database, id: string, questId: QuestId) {
  return db.prepare(`UPDATE ravens SET quest_id = ?, outcome = 'routed', reason = NULL WHERE raven_id = ? AND ${pending}`)
    .run(questId, id).changes === 1;
}

export function setRavenAside(db: Database, id: string, reason: string) {
  return db.prepare(`UPDATE ravens SET outcome = 'set aside', reason = ? WHERE raven_id = ? AND ${pending}`)
    .run(reason, id).changes === 1;
}

const goalIntake = `FROM history h JOIN quests q USING (quest_id) WHERE h.kind IN ('quest-started', 'outpost-started')
  AND json_type(h.detail, '$.startedBy') = 'text' AND json_type(h.detail, '$.ravenId') IS NULL`;

export function countIntake(db: Database) {
  return db.prepare<[], number>(`SELECT (SELECT COUNT(*) FROM ravens WHERE raven_id IS NOT NULL)
    + (SELECT COUNT(*) ${goalIntake})`).pluck().get()!;
}

export function readIntake(db: Database, offset: number, size: number, intakeId?: string) {
  return db.prepare<[string | null, string | null, number, number], {
    id: string; at: number; text: string; outcome: "Started" | "Waiting" | "Routed" | "Set aside";
    questId: QuestId | null; reason: string | null; link: string | null;
  }>(`
    WITH intake AS (
    SELECT r.raven_id AS id, r.arrived_at AS at, r.line AS text,
      CASE WHEN r.outcome = 'set aside' THEN 'Set aside'
        WHEN r.outcome = 'routed' AND EXISTS (
          SELECT 1 FROM history WHERE quest_id = r.quest_id AND kind = 'quest-started'
            AND json_extract(detail, '$.ravenId') = r.raven_id
        ) THEN 'Started'
        WHEN r.outcome = 'routed' THEN 'Routed' ELSE 'Waiting' END AS outcome,
      r.quest_id AS questId, r.reason, json_extract(r.facts, '$.link') AS link
    FROM ravens r WHERE r.raven_id IS NOT NULL
    UNION ALL
    SELECT 'goal-' || h.id, h.at, q.mandate, 'Started', h.quest_id, NULL, NULL
    ${goalIntake}
    ) SELECT * FROM intake WHERE (? IS NULL OR id = ?) ORDER BY at DESC, id DESC LIMIT ? OFFSET ?
  `).all(intakeId ?? null, intakeId ?? null, size, offset);
}

export type ReaderState = { cursor: string; lastGoodRead: number | null; lastError: string | null; failures: number; day: number; itemsToday: number };
export function readReader(db: Database, source: string): ReaderState {
  return db.prepare<[string], ReaderState>(`SELECT cursor, last_good AS lastGoodRead, last_error AS lastError,
    failures, day, count AS itemsToday FROM raven_readers WHERE source = ?`).get(source)
    ?? { cursor: "", lastGoodRead: null, lastError: null, failures: 0, day: 0, itemsToday: 0 };
}
export function saveReader(db: Database, source: string, { cursor, lastGoodRead, lastError, failures, day, itemsToday }: ReaderState) {
  db.prepare("INSERT OR REPLACE INTO raven_readers VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(source, cursor, lastGoodRead, lastError, failures, day, itemsToday);
}
