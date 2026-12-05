import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { journalOrder } from "../core/journal.ts";
import { compareAsks, projectNeeds } from "../core/needs.ts";
import { surfacesRpc, type RowIdentity } from "../core/surfaces-rpc.ts";
import type { Database } from "../store/db.ts";
import type { JournalStore } from "../store/journal.ts";
import { readGlobalPause } from "../store/pause.ts";
import { readPlan } from "../store/plans.ts";
import type { Asks } from "./asks.ts";
import { resolveThreadIdentity } from "./identity.ts";
import type { QuestService } from "./quests.ts";
import { pendingSettings } from "./settings/rpc.ts";
import type { SettingsStore } from "./settings/store.ts";

export function registerSurfacesRpc(bb: BbPluginApi, db: Database, quests: QuestService,
  asks: Asks, settings: SettingsStore, journal: JournalStore,
) {
  function clientOnly(kind: string) {
    if (kind !== "client") throw new experimental_PluginRpcRefusal({
      code: "forbidden", message: "Use the Tavern client to view these surfaces.",
    });
  }
  bb.rpc.register(surfacesRpc, {
    async "rows.identity"({ threadIds }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const ids = [...new Set(threadIds)];
      if (!ids.some(id => resolveThreadIdentity(db, id))) return [];
      const standings = new Map((await quests.standing()).map(row => [row.quest.questId, row]));
      return ids.flatMap<RowIdentity>(threadId => {
        const owner = resolveThreadIdentity(db, threadId);
        if (!owner) return [];
        const root = owner.job === "descendant" ? resolveThreadIdentity(db, owner.rootThreadId) : owner;
        const standing = standings.get(owner.questId);
        if (!root || root.job === "descendant" || !standing) return [];
        return [{
          threadId, questId: owner.questId, kind: owner.questKind,
          job: root.job === "keeper" && owner.questKind === "home" ? "home-keeper" : root.job,
          former: root.job === "keeper" && root.state === "fenced",
          descendant: owner.job === "descendant", standing,
        }];
      });
    },
    async "needs.list"(_, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const standings = await quests.standing();
      return { ...projectNeeds(asks.list(), pendingSettings(settings), standings), standings, paused: !!readGlobalPause(db) };
    },
    async "quest.view"({ questId }, { experimental_caller }) {
      clientOnly(experimental_caller.kind);
      const [standing] = await quests.standing(questId);
      return {
        standing, plan: readPlan(db, questId),
        steps: journalOrder(journal.read(standing.keeper.threadId)).map(({ id, text, parent, status, evidence }) =>
          ({ id, text, parent, status, evidence: [...evidence] })),
        asks: asks.list(questId).sort(compareAsks),
      };
    },
  });
}
