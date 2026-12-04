import { z } from "zod";
import { WORKER_JOBS } from "../../core/jobs.ts";
import { LEDGER_SECTIONS } from "../../core/ledger.ts";
import type { QuestService } from "../quests.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerLedgerTool(registry: ReturnType<typeof createToolRegistry>, quests?: QuestService) {
  registry.register("ledger", ["questKeeper", ...WORKER_JOBS], {
    description: "Read a section of your quest ledger. Defaults to plan. Workers see their brief, plan and open asks and held acts only. Pass nextOffset as offset to read the next page.",
    parameters: z.strictObject({ section: z.enum(LEDGER_SECTIONS).optional(), offset: z.number().int().min(0).optional() }),
    execute({ section = "plan", offset = 0 }, { threadId }) {
      if (!quests) throw new Error("Tavern quests are not loaded.");
      return JSON.stringify(quests.ledger(threadId, section, offset));
    },
  });
}
