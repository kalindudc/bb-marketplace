import { randomUUID } from "node:crypto";
import { AskRefusal, OWN_WORDS, askView, receipt, type AskView, type Receipt } from "../core/ask.ts";
import type { Database } from "./db.ts";
import { latestSetupThread } from "./setup.ts";

type Row = { draft: string; answer: string | null };
const decode = (row: Row): AskView => askView.parse({ ...JSON.parse(row.draft), answer: row.answer && JSON.parse(row.answer),
  status: row.answer ? "answered" : "open" });

export function setupAsk(db: Database, id: string) {
  const row = db.prepare<[string], Row>("SELECT draft, answer FROM setup_asks WHERE id = ?").get(id);
  if (!row) return;
  const view = decode(row);
  if (view.status === "open" && latestSetupThread(db)?.threadId !== view.threadId) {
    return { ...view, status: "withdrawn" as const, withdrawnReason: "A new setup interview started." };
  }
  return view;
}

export function openSetupAsks(db: Database) {
  return db.prepare<[string | null], Row>("SELECT draft, answer FROM setup_asks WHERE thread_id = ? AND answer IS NULL ORDER BY rowid")
    .all(latestSetupThread(db)?.threadId ?? null).map(decode);
}

export function insertSetupAsk(db: Database, threadId: string, createdAt: number,
  draft: Pick<AskView, "question" | "options" | "recommendation" | "why" | "meanwhile" | "questions">) {
  const view = askView.parse({ ...draft, id: randomUUID(), questId: "", threadId, createdAt, asker: "Tavern setup",
    setup: true, custom: OWN_WORDS, defaultAt: null, version: 1, status: "open", withdrawnReason: null, replacedBy: null, answer: null, exact: null });
  db.prepare("INSERT INTO setup_asks (id, thread_id, created_at, draft) VALUES (?, ?, ?, ?)")
    .run(view.id, threadId, createdAt, JSON.stringify(view));
  return view;
}

export function answerSetupAsk(db: Database, view: AskView, version: number, answer: Receipt, wake: boolean) {
  if (view.version !== version || view.status !== "open" || !db.prepare(
    "UPDATE setup_asks SET answer = ?, delivered_at = ? WHERE id = ? AND answer IS NULL",
  ).run(JSON.stringify(answer), wake ? null : answer.at, view.id).changes) throw new AskRefusal("This setup question is no longer open.");
}

export function pendingSetupAnswers(db: Database) {
  return db.prepare<[], { id: string; threadId: string; answer: string }>(`SELECT id, thread_id AS threadId, answer FROM setup_asks
    WHERE answer IS NOT NULL AND delivered_at IS NULL ORDER BY created_at, rowid`).all()
    .map(row => ({ ...row, answer: receipt.parse(JSON.parse(row.answer)) }));
}
