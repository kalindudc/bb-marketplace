import type { RollbackDetails } from "../core/work.ts";
import { forgeDeploy, type ForgeDeploy } from "../core/forge-events.ts";
import type { QuestId } from "../core/ids.ts";
import { cleanRavenText } from "../core/raven.ts";
import type { Database } from "./db.ts";
import { readWork } from "./work.ts";

const terminal = "d.state IN ('success', 'failure', 'error')";
export const isDeployFailure = (state: ForgeDeploy["state"]) => state === "failure" || state === "error";

export function recordDeployment(db: Database, forge: string, repository: string, event: ForgeDeploy) {
  db.prepare(`INSERT INTO deployments (forge, repository, event_id, environment, state, sha, at, url, source_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (forge, repository, event_id) DO UPDATE SET source_id = excluded.source_id
    WHERE deployments.source_id IS NULL AND excluded.source_id IS NOT NULL`)
    .run(forge, repository, event.id, event.environment, event.state, event.sha, Date.parse(event.at), event.url ?? null, event.sourceId ?? null);
  return db.prepare<[string, string, string, string, string, string, number], number>(`SELECT id FROM deployments
    WHERE forge = ? AND repository = ? AND event_id = ? AND environment = ? AND state = ? AND sha = ? AND at = ?`)
    .pluck().get(forge, repository, event.id, event.environment, event.state, event.sha, Date.parse(event.at));
}

export function knownGitHubDeployments(db: Database, forge: string, repository: string, ids: number[]) {
  const rows = db.prepare<[string, string, string], Omit<ForgeDeploy, "v" | "at"> & { at: number; sourceId: number }>(`
    SELECT event_id AS id, environment, state, sha, at, url, source_id AS sourceId FROM deployments
    WHERE forge = ? AND repository = ? AND source_id IN (SELECT value FROM json_each(?))
    ORDER BY at, id`).all(forge, repository, JSON.stringify(ids));
  const latest = new Map(rows.map(({ sourceId, state }) => [sourceId, state]));
  const known = new Map<number, ForgeDeploy[]>();
  for (const { at, url, ...row } of rows) {
    const state = latest.get(row.sourceId);
    if (state === "pending" || state === "in-progress") continue;
    const events = known.get(row.sourceId) ?? [];
    events.push(forgeDeploy.parse({ ...row, v: 1, at: new Date(at).toISOString(), url: url ?? undefined, change: undefined }));
    known.set(row.sourceId, events);
  }
  return known;
}

export const previousDeploy = (db: Database, id: number) => db.prepare<[number], string>(`
  SELECT d.sha FROM deployments d JOIN deployments event ON event.id = ?
  WHERE d.forge = event.forge AND d.repository = event.repository AND d.environment = event.environment
    AND d.state = 'success' AND (d.at, d.id) < (event.at, event.id)
  ORDER BY d.at DESC, d.id DESC LIMIT 1`).pluck().get(id);

type StoredDeploy = { id: number; environment: string; state: ForgeDeploy["state"]; url: string | null };
const itemDeploys = `SELECT d.id, d.environment, d.state, d.url FROM work_deployments w
  JOIN deployments d ON d.id = w.deployment
  WHERE w.quest_id = ? AND w.item = ? AND d.environment = coalesce(?, d.environment)`;
export const latestDeploy = (db: Database, questId: QuestId, item: string, environment?: string) =>
  db.prepare<[QuestId, string, string | null], StoredDeploy>(`${itemDeploys} AND ${terminal}
    ORDER BY d.at DESC, d.id DESC LIMIT 1`).get(questId, item, environment ?? null);

export function failedDeploy(db: Database, questId: QuestId, item: string, environment?: string) {
  const rows = db.prepare<[QuestId, string, string | null], StoredDeploy>(`${itemDeploys}
    ORDER BY d.at DESC, d.id DESC`).all(questId, item, environment ?? null);
  const byEnvironment = new Map<string, StoredDeploy>();
  for (const row of rows) if (!byEnvironment.has(row.environment)) byEnvironment.set(row.environment, row);
  const failures = [...byEnvironment.values()].filter(row => isDeployFailure(row.state));
  if (failures.length !== 1) throw new Error(failures.length ? "Name the environment of the failed deploy." : "Choose a work item with a failed deploy.");
  return failures[0];
}

export function prepareRollback(db: Database, questId: QuestId, item: string, command: string, undo: string, environment?: string) {
  if (readWork(db, questId, item)?.state === "reverted") throw new Error("Choose a work item with a failed deploy.");
  const deployment = failedDeploy(db, questId, item, environment);
  command = cleanRavenText(command);
  undo = cleanRavenText(undo);
  db.prepare(`INSERT INTO rollback_notes (quest_id, item, deployment, command, undo) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (quest_id, command) DO UPDATE SET item = excluded.item, deployment = excluded.deployment, undo = excluded.undo`)
    .run(questId, item, deployment.id, command, undo);
  return { item, environment: deployment.environment, url: deployment.url, command, undo };
}

export const recordedRollback = (db: Database, questId: QuestId, command: string) =>
  db.prepare<[QuestId, string], RollbackDetails>(`SELECT r.item, r.undo, d.environment, d.url FROM rollback_notes r
    JOIN deployments d ON d.id = r.deployment JOIN work_items w ON w.quest_id = r.quest_id AND w.id = r.item
    WHERE r.quest_id = ? AND r.command = ? AND w.state <> 'reverted' AND d.state IN ('failure', 'error')
      AND r.deployment = (
        SELECT next.id FROM work_deployments wd JOIN deployments next ON next.id = wd.deployment
        WHERE wd.quest_id = r.quest_id AND wd.item = r.item AND next.environment = d.environment
        ORDER BY next.at DESC, next.id DESC LIMIT 1
      )`).get(questId, command);
