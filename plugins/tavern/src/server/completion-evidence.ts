import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { forgeOid } from "../core/forge-events.ts";
import type { QuestId } from "../core/ids.ts";
import type { Settings } from "../core/settings.ts";
import { guardHost } from "../host/guard-contract.ts";
import type { Database } from "../store/db.ts";
import type { doneWhenProgress, VerdictBacking } from "../store/progress.ts";
import { forgeCheckLabel, type ForgeService } from "./forges/state.ts";

export function createCompletionEvidence(bb: BbPluginApi, db: Database, settings: () => Readonly<Settings>, forges?: Pick<ForgeService, "state">) {
  const changes = db.prepare<[QuestId, string], { forge: string | null; url: string | null; cwd: string | null; head: string }>(`
    SELECT w.forge, w.url, w.checkout AS cwd, (SELECT e.change_head FROM forge_events e
      WHERE e.quest_id = w.quest_id AND e.item = w.id AND e.change_head IS NOT NULL
      ORDER BY e.observed_at DESC, e.rowid DESC LIMIT 1) AS head
    FROM work_items w WHERE w.quest_id = ? AND w.kind = 'pr' AND EXISTS (
      SELECT 1 FROM forge_events e WHERE e.quest_id = w.quest_id AND e.item = w.id AND e.change_head = ?
    ) ORDER BY w.id
  `);

  async function localHead({ maker, commit }: VerdictBacking) {
    try {
      const thread = await bb.sdk.threads.get({ threadId: maker });
      if (!thread.environmentId) return;
      const env = await bb.sdk.environments.get({ environmentId: thread.environmentId });
      if (!env.isGitRepo || !env.path || env.projectId !== thread.projectId) return;
      const host = bb.hosts.experimental_client({ contract: guardHost });
      const { head } = await host.call("checkoutInfo", { path: env.path, checkedCommit: commit }, { hostId: env.hostId });
      return head ?? undefined;
    } catch {
      // A missing checkout is not evidence that another commit replaced this one.
      return undefined;
    }
  }

  return async (questId: QuestId, evidence: ReturnType<typeof doneWhenProgress>, refresh = false) => {
    const checked = new Map<string, Promise<string | undefined>>();
    const liveHeads = new Map<string, Promise<string | undefined>>();
    async function replacement(verdict: VerdictBacking) {
      const commit = verdict.commit.toLowerCase();
      if (!forgeOid.test(commit)) return;
      const tracked = changes.all(questId, commit);
      const heads = tracked.length ? await Promise.all(tracked.map(({ forge, url, cwd, head }) => {
        if (!refresh || !forges || !forge || !url || !cwd) return head;
        const key = `${forge} ${url}`;
        if (!liveHeads.has(key)) liveHeads.set(key, forges.state(forge, { selector: url, cwd }, settings)
          .then(row => row.head, () => undefined));
        return liveHeads.get(key)!.then(current => current ?? head);
      })) : [await localHead({ ...verdict, commit })];
      return heads.find(head => head && forgeOid.test(head) && forgeCheckLabel(head, [commit]).state === "changed");
    }
    return Promise.all(evidence.map(async row => {
      if (row.backing?.kind !== "verdict") return row;
      if (!checked.has(row.backing.id)) checked.set(row.backing.id, replacement(row.backing));
      const currentHead = await checked.get(row.backing.id)!;
      return currentHead ? { ...row, backing: { ...row.backing, currentHead } } : row;
    }));
  };
}
