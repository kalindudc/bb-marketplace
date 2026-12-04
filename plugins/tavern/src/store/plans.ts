import type { QuestId } from "../core/ids.ts";
import { emptyPlan, type Plan } from "../core/plan.ts";
import type { Database } from "./db.ts";

type Row = { changeCount: number; doneWhen: string; deliverables: string; rules: string; notes: string };

export function readPlan(db: Database, questId: QuestId): Plan {
  const row = db.prepare<[QuestId], Row>(`
    SELECT done_when AS doneWhen, deliverables, rules, notes, change_count AS changeCount FROM plans WHERE quest_id = ?
  `).get(questId);
  if (!row) return emptyPlan();
  return { changeCount: row.changeCount, doneWhen: JSON.parse(row.doneWhen),
    deliverables: JSON.parse(row.deliverables), rules: JSON.parse(row.rules), notes: JSON.parse(row.notes) };
}

export function writePlan(db: Database, questId: QuestId, plan: Plan): void {
  db.prepare(`
    INSERT INTO plans (quest_id, done_when, deliverables, rules, notes, change_count) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (quest_id) DO UPDATE SET done_when = excluded.done_when, deliverables = excluded.deliverables,
      rules = excluded.rules, notes = excluded.notes, change_count = excluded.change_count
  `).run(questId, JSON.stringify(plan.doneWhen), JSON.stringify(plan.deliverables), JSON.stringify(plan.rules),
    JSON.stringify(plan.notes), plan.changeCount);
}
