import type { QuestId } from "../core/ids.ts";
import type { Database } from "./db.ts";
import { appendHistory } from "./history.ts";

type SpendHold = { cap: number; askId: string };

export function readSpendHold(db: Database, questId: QuestId) {
  return db.prepare<[QuestId], SpendHold>("SELECT cap_usd AS cap, ask_id AS askId FROM spend_holds WHERE quest_id = ?").get(questId);
}

export function clearSpendHold(db: Database, questId: QuestId, at: number) {
  const hold = readSpendHold(db, questId);
  if (hold) {
    db.prepare("DELETE FROM spend_holds WHERE quest_id = ?").run(questId);
    appendHistory(db, { questId, at, kind: "spend-released", detail: { cap: hold.cap } });
  }
  return hold;
}

export function writeSpendCap(db: Database, questId: QuestId, usd: number, at: number) {
  db.prepare("UPDATE quests SET spend_cap_usd = ? WHERE quest_id = ?").run(usd, questId);
  appendHistory(db, { questId, at, kind: "spend-cap-set", detail: { usd } });
}
