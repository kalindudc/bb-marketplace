import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";
import { appendHistory } from "./history.ts";
import { enqueueWake } from "./outbox.ts";

export function applyAskAnswer(
  db: Database, input: { questId: QuestId; askId: string; version: number; answer: string }, at: number,
): boolean {
  const { questId, askId, version, answer } = input;
  return db.transaction(() => {
    const updated = db.prepare(`
      UPDATE asks SET answer = ? WHERE quest_id = ? AND id = ? AND version = ? AND answer IS NULL
    `).run(answer, questId, askId, version);
    if (!updated.changes) return false;
    appendHistory(db, { questId, at, kind: "ask-answered", detail: { askId, version, answer } });
    const queued = enqueueWake(db, {
      id: `ask-answer:${askId}:${version}`, questId, kind: "answer", event: `Ask ${askId} was answered: ${answer}`,
    }, at);
    if (!queued) throw new Error("Answer already has a delivery");
    return true;
  }).immediate();
}
