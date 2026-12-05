import type { RollbackDetails } from "../core/work.ts";
import type { ForgeDeploy } from "../core/forge-events.ts";
import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";

const terminal = "d.state IN ('success', 'failure', 'error')";
export const isDeployFailure = (state: ForgeDeploy["state"]) => state === "failure" || state === "error";

export function recordDeployment(db: Database, forge: string, repository: string, event: ForgeDeploy) {
  db.prepare(`INSERT INTO deployments (forge, repository, event_id, environment, state, sha, at, url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .run(forge, repository, event.id, event.environment, event.state, event.sha, Date.parse(event.at), event.url ?? null);
  return db.prepare<[string, string, string, string, string, string, number], number>(`SELECT id FROM deployments
    WHERE forge = ? AND repository = ? AND event_id = ? AND environment = ? AND state = ? AND sha = ? AND at = ?`)
    .pluck().get(forge, repository, event.id, event.environment, event.state, event.sha, Date.parse(event.at));
}

export const previousDeploy = (db: Database, id: number) => db.prepare<[number], string>(`
  SELECT d.sha FROM deployments d JOIN deployments event ON event.id = ?
  WHERE d.forge = event.forge AND d.repository = event.repository AND d.environment = event.environment
    AND d.state = 'success' AND (d.at, d.id) < (event.at, event.id)
  ORDER BY d.at DESC, d.id DESC LIMIT 1`).pluck().get(id);

type StoredDeploy = { id: number; environment: string; state: ForgeDeploy["state"]; url: string | null };
const latestTerminal = `SELECT d.id, d.environment, d.state, d.url FROM work_deployments w
  JOIN deployments d ON d.id = w.deployment
  WHERE w.quest_id = ? AND w.item = ? AND ${terminal}`;
export const latestDeploy = (db: Database, questId: QuestId, item: string, environment?: string) =>
  db.prepare<[QuestId, string, string | null], StoredDeploy>(`${latestTerminal} AND d.environment = coalesce(?, d.environment)
    ORDER BY d.at DESC, d.id DESC LIMIT 1`).get(questId, item, environment ?? null);

export function failedDeploy(db: Database, questId: QuestId, item: string, environment?: string) {
  const rows = db.prepare<[QuestId, string, string | null], StoredDeploy>(`${latestTerminal}
    AND d.environment = coalesce(?, d.environment)
    ORDER BY d.at DESC, d.id DESC`).all(questId, item, environment ?? null);
  const byEnvironment = new Map<string, StoredDeploy>();
  for (const row of rows) if (!byEnvironment.has(row.environment)) byEnvironment.set(row.environment, row);
  const failures = [...byEnvironment.values()].filter(row => isDeployFailure(row.state));
  if (failures.length !== 1) throw new Error(failures.length ? "Name the environment of the failed deploy." : "Choose a work item with a failed deploy.");
  return failures[0];
}

export function prepareRollback(db: Database, questId: QuestId, item: string, command: string, undo: string, environment?: string) {
  const deployment = failedDeploy(db, questId, item, environment);
  db.prepare(`INSERT INTO rollback_notes (quest_id, item, deployment, command, undo) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (quest_id, command) DO UPDATE SET item = excluded.item, deployment = excluded.deployment, undo = excluded.undo`)
    .run(questId, item, deployment.id, command, undo);
  return { item, environment: deployment.environment, url: deployment.url, undo };
}

export const recordedRollback = (db: Database, questId: QuestId, command: string) =>
  db.prepare<[QuestId, string], RollbackDetails>(`SELECT r.item, r.undo, d.environment, d.url FROM rollback_notes r
    JOIN deployments d ON d.id = r.deployment WHERE r.quest_id = ? AND r.command = ?`).get(questId, command);
