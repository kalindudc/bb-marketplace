import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Database } from "../../../src/store/db.ts";
import { createQuest } from "../../../src/store/quests.ts";

const rpc = defineRpcContract({
  "authority.setup": { input: z.object({ actor: z.string(), home: z.string() }), output: z.string() },
  "authority.receipts": { input: z.string(), output: z.json() },
});

export function registerAuthorityProbe(bb: BbPluginApi, db: Database, projectId: string) {
  bb.rpc.register(rpc, {
    "authority.setup": async ({ actor, home }) => {
      for (const threadId of [actor, home]) {
        const thread = await bb.sdk.threads.get({ threadId });
        if (thread.projectId !== projectId) throw new Error("Not an authority fixture thread");
      }
      return db.transaction(() => {
        createQuest(db, { kind: "home", shortName: "home", title: "Home", mandate: "Fixture",
          keeper: { name: "Home", threadId: home } }, Date.now());
        return createQuest(db, { kind: "quest", shortName: "authority", title: "Authority", mandate: "Fixture",
          keeper: { name: "Fixture", threadId: actor } }, Date.now()).questId;
      }).immediate();
    },
    "authority.receipts": (questId) => db.prepare<[string], { kind: string; detail: string }>(
      "SELECT kind, detail FROM history WHERE quest_id = ? AND kind LIKE 'held-act-%' ORDER BY id",
    ).all(questId),
  });
}
