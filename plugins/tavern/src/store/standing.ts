import type { QuestId } from "../core/ids.ts";
import { isEnded, type Standing, type WaitingWork } from "../core/standing.ts";
import type { WorkState } from "../core/work.ts";
import type { Database } from "./db.ts";
import { appendHistory } from "./history.ts";

type Recorded = Pick<Standing, "state" | "reason"> & { changedAt: number };

export function readRecordedStanding(db: Database, questId: QuestId) {
  return db.prepare<[QuestId], Recorded>(`
    SELECT state, reason, changed_at AS changedAt FROM quest_standing WHERE quest_id = ?
  `).get(questId);
}

export function recordStanding(db: Database, questId: QuestId, { state, reason }: Pick<Standing, "state" | "reason">, at: number) {
  const noChange = (before?: Recorded) => (!before && isEnded(state)) || (before?.state === state && before.reason === reason);
  if (noChange(readRecordedStanding(db, questId))) return;
  db.transaction(() => {
    const before = readRecordedStanding(db, questId);
    if (noChange(before)) return;
    const changed = !!before && before.state !== state;
    db.prepare(`INSERT INTO quest_standing VALUES (?, ?, ?, ?)
      ON CONFLICT (quest_id) DO UPDATE SET state = excluded.state, reason = excluded.reason, changed_at = excluded.changed_at
    `).run(questId, state, reason, changed ? at : before?.changedAt ?? at);
    if (changed) appendHistory(db, { questId, at, kind: "standing-changed", detail: {
      from: before.state, state, reason, label: state === "On track" ? "Back on track" : state,
    } });
  }).immediate();
}

export function standingSweepTargets(db: Database) {
  return db.prepare<[], { questId: QuestId; threadId: string | null }>(`
    SELECT q.quest_id AS questId, CASE WHEN q.state = 'open' AND q.retired_at IS NULL THEN sh.thread_id END AS threadId
    FROM quests q JOIN slot_holders sh ON sh.quest_id = q.quest_id AND sh.ended_at IS NULL
    LEFT JOIN quest_standing s USING (quest_id)
    WHERE (q.state = 'open' AND q.retired_at IS NULL) OR s.state NOT IN ('Done', 'Dropped', 'Retired')
  `).all();
}

type Work = { title: string; url: string | null; state: WorkState; wait: WaitingWork["kind"] | null; since: number };
function workSubject({ title, url }: Work) {
  const change = url && /^https:\/\/[^/]+\/(.+?)(?:\/-)?\/[^/]+\/(\d+)\/?$/.exec(url);
  return change ? `${change[1]}#${change[2]}` : title;
}

export function standingWork(db: Database, questId: QuestId) {
  const work = db.prepare<[QuestId], Work>(`
    SELECT w.title, w.url, w.state,
      CASE
        WHEN w.kind = 'pr' AND w.state IN ('draft', 'in-review', 'approved', 'queued')
          AND json_array_length(f.snapshot, '$.pendingChecks') > 0 THEN 'checks'
        WHEN w.kind = 'pr' AND w.state = 'in-review' THEN 'review'
        WHEN w.kind = 'pr' AND w.state IN ('approved', 'queued') THEN 'merge'
        WHEN w.kind = 'deploy' AND (w.state = 'queued' OR w.state = 'planned' AND
          (w.url IS NOT NULL OR EXISTS (SELECT 1 FROM work_deps d WHERE d.quest_id = w.quest_id AND d.item = w.id)))
          THEN 'deploy'
        WHEN w.kind IN ('pr', 'deploy') AND w.state NOT IN ('closed', 'reverted') AND EXISTS (
          SELECT 1 FROM work_deployments wd JOIN deployments d ON d.id = wd.deployment
          WHERE wd.quest_id = w.quest_id AND wd.item = w.id AND d.state IN ('pending', 'in-progress')
            AND NOT EXISTS (
              SELECT 1 FROM work_deployments wd2 JOIN deployments d2 ON d2.id = wd2.deployment
              WHERE wd2.quest_id = wd.quest_id AND wd2.item = wd.item AND d2.environment = d.environment AND (d2.at, d2.id) > (d.at, d.id)
            )) THEN 'deploy'
      END AS wait, w.updated_at AS since
    FROM work_items w LEFT JOIN forge_item_watch f ON f.quest_id = w.quest_id AND f.item = w.id
    WHERE w.quest_id = ? AND (w.state = 'changes-requested' OR wait IS NOT NULL)
    ORDER BY (w.state = 'changes-requested') DESC, w.updated_at DESC, w.id
    LIMIT 1
  `).get(questId);
  if (!work) return {};
  const subject = workSubject(work);
  if (work.state === "changes-requested") return { changesRequested: subject };
  if (work.wait) return { waitingWork: { kind: work.wait, subject, since: work.wait === "checks" ? undefined : work.since } satisfies WaitingWork };
  return {};
}
