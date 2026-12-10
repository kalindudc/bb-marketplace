import { LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import { SINCE_FIRST_PAGE } from "../core/since.ts";
import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";
import type { QuestKind } from "../core/quest.ts";

type Boundary = { through: number; at: number | null };
const scope = (questId?: QuestId) => questId ?? "room";
const absent: Boundary = { through: 0, at: null };

const scoped = `h.id <= @through AND (@questId IS NULL OR h.quest_id = @questId)`;
const notable = `(h.kind IN ('quest-closed', 'thread-failed', 'delivery-failed', 'raven', 'raven-outcome', 'plan-changed',
      'keeper-replaced', 'keeper-check', 'quest-started', 'outpost-started', 'outpost-quest-started', 'outpost-quest-closed', 'outpost-retired',
      'work-unblocked', 'spend-held', 'worker-archive-blocked')
    OR h.kind = 'raven-reply' AND json_extract(h.detail, '$.delivery') IN ('failed', 'unconfirmed')
    OR h.kind = 'work-state' AND json_extract(h.detail, '$.to') = 'merged'
    OR h.kind = 'forge-event' AND json_extract(h.detail, '$.event') = 'deploy-failed'
    OR h.kind = 'worker-report' AND (q.kind = 'outpost' OR json_type(h.detail, '$.verdict') = 'object'
      OR EXISTS (SELECT 1 FROM reports r WHERE r.history_id = h.id AND r.verdict_id IS NOT NULL))
    OR h.kind IN ('held-act-approved', 'held-act-declined') AND json_type(h.detail, '$.issuer') = 'text' AND json_type(h.detail, '$.rowId') IS NULL
    OR h.kind = 'ask-answered' AND json_extract(h.detail, '$.answer.surface') IN ('slack', 'thread', 'timer'))`;

type Event = { id: number; at: number; questId: QuestId; kind: string; detail: string };

export function readBoundary(db: Database, questId?: QuestId) {
  return db.prepare<[string], Boundary>("SELECT through, at FROM looked WHERE scope = ?").get(scope(questId)) ?? absent;
}

const boundsFor = (db: Database, questId?: QuestId, snapshot?: number) => {
  const boundary = readBoundary(db, questId);
  const latest = db.prepare<[], number>("SELECT COALESCE(MAX(id), 0) FROM history").pluck().get()!;
  return { at: boundary.at, bounds: { questId: questId ?? null, through: Math.min(snapshot ?? latest, latest), since: boundary.through } };
};

export function sinceHistory(db: Database, questId?: QuestId, snapshot?: number, offset = 0, kind?: string, room = false) {
  const { at, bounds } = boundsFor(db, room ? undefined : questId, snapshot);
  const query = { ...bounds, questId: questId ?? null, kind: kind ?? null };
  const where = `${scoped} AND (@kind IS NULL OR h.kind = @kind) AND (@kind IS NOT NULL OR h.id > @since)
    ${!kind || room ? `AND ${notable}` : ""}`;
  const count = db.prepare<[typeof query], number>(`SELECT COUNT(*) FROM history h JOIN quests q ON q.quest_id = h.quest_id WHERE ${where}`).pluck().get(query)!;
  const size = kind || offset > 0 ? LEDGER_PAGE_SIZE : SINCE_FIRST_PAGE;
  const rows = db.prepare<[typeof query & { size: number; offset: number }], Event>(`
    SELECT h.id, h.at, h.quest_id AS questId, h.kind, h.detail
    FROM history h JOIN quests q ON q.quest_id = h.quest_id
    WHERE ${where} ORDER BY h.at DESC, h.id DESC LIMIT @size OFFSET @offset
  `).all({ ...query, size, offset });
  return { at, through: bounds.through, count, next: offset + size < count ? offset + size : null,
    rows: rows.map(row => ({ ...row, unread: row.id > bounds.since })) };
}

type Bucket = Event & { questKind: QuestKind; count: number; unread: number };

export function sinceGroups(db: Database, questId?: QuestId, snapshot?: number, offset = 0) {
  const { at, bounds } = boundsFor(db, questId, snapshot);
  const where = `${scoped}${questId ? "" : ` AND ${notable}`}`;
  const count = db.prepare<[typeof bounds], number>(`
    SELECT COUNT(*) FROM history h JOIN quests q ON q.quest_id = h.quest_id WHERE ${where} AND h.id > @since`
  ).pluck().get(bounds)!;
  const size = SINCE_FIRST_PAGE;
  const rows = db.prepare<[typeof bounds & { size: number; offset: number }], Bucket>(`
    WITH groups AS (
      SELECT h.quest_id, MAX(h.at) AS latest, MAX(h.id) AS newest
      FROM history h JOIN quests q ON q.quest_id = h.quest_id WHERE ${where}
      GROUP BY h.quest_id ORDER BY latest DESC, newest DESC LIMIT @size OFFSET @offset
    ), buckets AS (
      SELECT h.id, h.at, h.quest_id AS questId, h.kind, q.kind AS questKind,
        COUNT(*) OVER bucket AS count, SUM(h.id > @since) OVER bucket AS unread,
        ROW_NUMBER() OVER (bucket ORDER BY h.at DESC, h.id DESC) AS rank,
        g.latest, g.newest
      FROM groups g JOIN history h ON h.quest_id = g.quest_id JOIN quests q ON q.quest_id = h.quest_id
      WHERE ${where} WINDOW bucket AS (PARTITION BY h.quest_id, h.kind)
    )
    SELECT b.*, h.detail FROM buckets b JOIN history h ON h.id = b.id
    WHERE b.rank = 1 ORDER BY b.latest DESC, b.newest DESC, b.at DESC, b.id DESC
  `).all({ ...bounds, size: size + 1, offset });
  const groups = new Map<QuestId, { questId: QuestId; questKind: QuestKind; count: number; buckets: Bucket[] }>();
  let more = false;
  for (const row of rows) {
    let group = groups.get(row.questId);
    if (!group) {
      if (groups.size === size) { more = true; break; }
      group = { questId: row.questId, questKind: row.questKind, count: 0, buckets: [] };
      groups.set(row.questId, group);
    }
    group.count += row.count;
    group.buckets.push(row);
  }
  return { at, through: bounds.through, count, next: more ? offset + size : null, groups: [...groups.values()] };
}

export function markLooked(db: Database, questId: QuestId | undefined, through: number, now: number) {
  db.prepare(`INSERT INTO looked (scope, through, at)
    VALUES (?, MIN(?, (SELECT COALESCE(MAX(id), 0) FROM history)), ?)
    ON CONFLICT(scope) DO UPDATE SET through = excluded.through, at = excluded.at
    WHERE excluded.through > looked.through`).run(scope(questId), through, now);
}
