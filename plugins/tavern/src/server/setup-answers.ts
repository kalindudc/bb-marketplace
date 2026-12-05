import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Database } from "../store/db.ts";
import { readGlobalPause } from "../store/pause.ts";
import { pendingSetupAnswers } from "../store/setup-asks.ts";
import { sendAgentMessage } from "./agent-message.ts";

export async function deliverSetupAnswers(db: Database, send: BbPluginApi["sdk"]["threads"]["send"], signal?: AbortSignal) {
  const groups = new Map<string, ReturnType<typeof pendingSetupAnswers>>();
  for (const row of pendingSetupAnswers(db)) {
    const group = groups.get(row.threadId);
    if (group) group.push(row);
    else groups.set(row.threadId, [row]);
  }
  for (const [threadId, rows] of groups) {
    if (signal?.aborted || readGlobalPause(db)) return;
    await sendAgentMessage(send, threadId,
      [rows.map(({ answer }) => `Your setup answer${answer.batch ? "s" : ""}:\n${answer.text}`).join("\n\n")], () => {});
    const mark = db.prepare("UPDATE setup_asks SET delivered_at = ? WHERE id = ?");
    db.transaction(() => {
      const at = Date.now();
      for (const { id } of rows) mark.run(at, id);
    }).immediate();
  }
}
