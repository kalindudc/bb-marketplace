import { z } from "zod";
import { WORKER_JOBS } from "../../core/jobs.ts";
import { HOME_LEDGER_SECTIONS, LEDGER_SECTIONS, type HomeLedgerSection, type LedgerSection } from "../../core/ledger.ts";
import type { QuestId } from "../../core/ids.ts";
import type { Home } from "../home.ts";
import type { QuestService } from "../quests.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerLedgerTool(registry: ReturnType<typeof createToolRegistry>, quests?: QuestService, home?: Home) {
  const offset = z.number().int().min(0).optional();
  const local = z.strictObject({ section: z.enum(LEDGER_SECTIONS).optional(), offset });
  const sections = [...new Set([...LEDGER_SECTIONS, ...HOME_LEDGER_SECTIONS])] as [LedgerSection | HomeLedgerSection, ...(LedgerSection | HomeLedgerSection)[]];
  registry.register("ledger", ["homeKeeper", "questKeeper", ...WORKER_JOBS], {
    description: "Read your ledger. Home defaults to standings. At home, read ravens or your held acts, or use questId for a plan, notes or charter. Other roles default to plan. Page with nextOffset.",
    parameters: z.strictObject({ section: z.enum(sections).optional(), offset, questId: z.string().min(1).optional() }),
    execute({ section, offset = 0, questId }, { threadId }) {
      if (!quests) throw new Error("Tavern quests are not loaded.");
      if (home?.isCurrent(threadId)) {
        if (section && !HOME_LEDGER_SECTIONS.includes(section as HomeLedgerSection)) throw new Error("Home sees standings, ravens, its own held acts and wakes, plans, notes and charters.");
        return home.ledger(threadId, section as HomeLedgerSection ?? "standing", offset, questId as QuestId | undefined);
      }
      if (questId || (section && !LEDGER_SECTIONS.includes(section as LedgerSection))) throw new Error("Read a section of your own quest ledger.");
      return quests.ledger(threadId, section as LedgerSection ?? "plan", offset);
    },
  }, { roles: ["questKeeper", ...WORKER_JOBS], parameters: local });
}
