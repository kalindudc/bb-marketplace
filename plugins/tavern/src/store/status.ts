import type { QuestId, ThreadId } from "../core/ids.ts";
import type { SlackStatus, StatusView } from "../core/status.ts";
import type { Database } from "./db.ts";
import { appendHistory, historyChanged } from "./history.ts";

type StatusDetail = {
  threadId: ThreadId; turnId: string; text: string; author: string;
  step?: string; minutesLeft?: number; automatic?: boolean; waited?: number;
  keeper?: string; slack?: SlackStatus; ended?: boolean;
};
type Row = { id: number; at: number; detail: string };

export function presentStatus({ id, at }: Pick<Row, "id" | "at">, row: StatusDetail): StatusView {
  return { id, at, text: row.text, author: row.author, ended: row.ended === true, automatic: row.automatic === true,
    ...(row.slack && { slack: row.slack }), ...(row.minutesLeft !== undefined && { minutesLeft: row.minutesLeft }) };
}

function statusStore(db: Database) {
  const fromThread = "FROM history WHERE kind = 'status' AND json_extract(detail, '$.threadId') = ?";
  const latest = db.prepare<[ThreadId, QuestId], Row>(`SELECT id, at, detail ${fromThread} AND quest_id = ? ORDER BY id DESC LIMIT 1`);
  const byTurn = db.prepare(`SELECT 1 ${fromThread}
    AND json_extract(detail, '$.turnId') = ? AND json_extract(detail, '$.ended') IS NULL
    AND (? IS NULL OR json_extract(detail, '$.text') = ?) LIMIT 1`);
  const open = db.prepare<[ThreadId], Row>(`SELECT id, at, detail ${fromThread} AND json_extract(detail, '$.ended') IS NULL ORDER BY id`);
  const drop = db.prepare("DELETE FROM history WHERE id = ?");
  const ended = db.prepare("UPDATE history SET detail = json_set(detail, '$.ended', json('true')) WHERE id = ?");
  const finish = db.transaction((threadId: ThreadId, keepTurn?: string) => {
    const turns = new Map<string, { id: number; special: boolean }[]>();
    for (const { id, detail } of open.all(threadId)) {
      const row: StatusDetail = JSON.parse(detail);
      if (row.turnId === keepTurn) continue;
      const turn = turns.get(row.turnId) ?? [];
      turn.push({ id, special: !!(row.automatic || row.slack) });
      turns.set(row.turnId, turn);
    }
    for (const turn of turns.values()) turn.forEach(({ id, special }, index) => {
      if (index === 0 || index === turn.length - 1 || special) ended.run(id);
      else drop.run(id);
    });
    if (turns.size) historyChanged(db);
  });
  const slack = db.prepare("UPDATE history SET detail = json_set(detail, '$.slack', ?) WHERE id = ? AND kind = 'status'");
  return { latest, byTurn, finish, slack };
}

const stores = new WeakMap<Database, ReturnType<typeof statusStore>>();
function store(db: Database) {
  let cached = stores.get(db);
  if (!cached) { cached = statusStore(db); stores.set(db, cached); }
  return cached;
}

export function latestStatus(db: Database, questId: QuestId, threadId: ThreadId): StatusView | undefined {
  const row = store(db).latest.get(threadId, questId);
  if (row) return presentStatus(row, JSON.parse(row.detail));
}

export function hasStatus(db: Database, threadId: ThreadId, turnId: string, text: string | null = null) {
  return store(db).byTurn.get(threadId, turnId, text, text) !== undefined;
}

export function appendStatus(db: Database, questId: QuestId, at: number, detail: StatusDetail) {
  return appendHistory(db, { questId, at, kind: "status", detail });
}

export function finishStatusTurns(db: Database, threadId: ThreadId, keepTurn?: string) {
  store(db).finish(threadId, keepTurn);
}

export function recoverStatusSlack(db: Database) {
  if (db.prepare(`UPDATE history SET detail = json_set(detail, '$.slack', 'unconfirmed')
    WHERE kind = 'status' AND json_extract(detail, '$.slack') = 'pending'`).run().changes) historyChanged(db);
}

export function setStatusSlack(db: Database, id: number, result: SlackStatus) {
  if (store(db).slack.run(result, id).changes) historyChanged(db);
}
