import { experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import { isHeld, type HeldMatch } from "../../core/held-acts.ts";
import { drainSetupHolds, grantDirectory, issueGrant } from "../../guard/grants-file.ts";
import type { Database } from "../../store/db.ts";
import { GRANT_MS } from "../../store/grants.ts";
import { isSetupThread } from "../../store/setup.ts";
import { exact } from "./card-reply.ts";

export function createSetupHolds(db: Database, dataDir: string, callbacks: {
  changed(threadId: string): void; opened(threadId: string): void; warn(message: string): void;
}) {
  const first = db.prepare<[string], { id: string; act: string; digest: string }>(
    "SELECT id, exact_act AS act, digest FROM setup_holds WHERE thread_id = ? AND state = 'waiting' ORDER BY rowid LIMIT 1");
  const insert = db.prepare(`INSERT OR IGNORE INTO setup_holds (id, thread_id, digest, exact_act, state)
    SELECT ?, ?, ?, ?, 'waiting' WHERE NOT EXISTS (
      SELECT 1 FROM setup_holds WHERE thread_id = ? AND digest = ? AND state = 'waiting'
    )`);
  const decide = db.prepare("UPDATE setup_holds SET state = ?, expires_at = ? WHERE id = ?");
  return {
    card(threadId: string) {
      const row = first.get(threadId);
      if (!row) return null;
      const match: HeldMatch = JSON.parse(row.act);
      return { id: row.id, kind: match.kind, target: match.target, command: exact({ match }), cwd: match.act.cwd };
    },
    answer(threadId: string, id: string, approve: boolean) {
      const expiresAt = Date.now() + GRANT_MS;
      const row = db.transaction(() => {
        const current = first.get(threadId);
        if (!current || current.id !== id) throw new experimental_PluginRpcRefusal({
          code: "conflict", message: "This setup hold is no longer open in this thread.",
        });
        decide.run(approve ? "approved" : "declined", approve ? expiresAt : null, id);
        return current;
      }).immediate();
      if (approve) issueGrant(grantDirectory(dataDir, threadId), { threadId, digest: row.digest, expiresAt }, id);
      callbacks.changed(threadId);
      if (first.get(threadId)) callbacks.opened(threadId);
      return { approved: approve };
    },
    sweep() {
      drainSetupHolds(dataDir, ({ recordId, threadId, match }) => {
        if (!recordId || !isHeld(match) || !isSetupThread(db, threadId)) return;
        const { digest } = match.act;
        const waiting = first.get(threadId);
        if (insert.run(recordId, threadId, digest, JSON.stringify(match), threadId, digest).changes && !waiting) {
          callbacks.changed(threadId);
          callbacks.opened(threadId);
        }
      }, callbacks.warn);
    },
  };
}
