import { z } from "zod";
import type { QuestService } from "../quests.ts";
import type { createToolRegistry } from "./registry.ts";

import type { QuestId } from "../../core/ids.ts";
import { closeClaims, closeFields } from "../../core/work.ts";
import { directive } from "./tavern-ask.ts";

const drop = z.boolean().optional();
const own = z.strictObject({ ...closeFields, drop });
const targets = z.array(z.string().regex(/^qst_.+$/)).min(1);
const home = z.strictObject({ questIds: targets, summary: closeFields.summary, notDone: closeFields.notDone.optional(), drop });

export function registerCloseTool(registry: ReturnType<typeof createToolRegistry>, quests?: QuestService) {
  registry.register("close", ["questKeeper", "homeKeeper"], {
    description: "Request close or drop. Give verdict or work item IDs or 'not met' for your quest. Home uses questIds and saved evidence. Show the ask directive verbatim.",
    parameters: own.partial({ doneWhen: true, notDone: true }).extend({ questIds: targets.optional() }),
    async execute({ drop, questIds, ...claims }, { threadId }) {
      if (!quests) throw new Error("Tavern quests are not loaded.");
      const result = questIds
        ? await quests.requestHomeClose(threadId, questIds as QuestId[], claims, drop === true)
        : await quests.requestClose(threadId, drop ? { dropped: claims.summary } : closeClaims.parse(claims));
      return result && "id" in result ? directive(result) : JSON.stringify(result ?? { state: "open" });
    },
  }, [{ roles: ["questKeeper"], parameters: own }, { roles: ["homeKeeper"], parameters: home }]);
}
