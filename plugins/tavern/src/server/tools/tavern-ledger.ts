import { z } from "zod";
import { WORKER_JOBS } from "../../core/jobs.ts";
import { HOME_LEDGER_SECTIONS, LEDGER_SECTIONS, WORKER_LEDGER_SECTIONS, type HomeLedgerSection, type LedgerSection } from "../../core/ledger.ts";
import { workFilters } from "../../core/work.ts";
import type { QuestId } from "../../core/ids.ts";
import type { Home } from "../home.ts";
import type { QuestService } from "../quests.ts";
import type { createToolRegistry } from "./registry.ts";

export function registerLedgerTool(registry: ReturnType<typeof createToolRegistry>, quests?: QuestService, home?: Home) {
  const offset = z.number().int().min(0).optional();
  const project = ["work", "progress", "forge"] as const;
  const local = z.strictObject({ section: z.enum([...LEDGER_SECTIONS, "standing", "charter", ...project]).optional(), offset, ...workFilters });
  const worker = z.strictObject({ section: z.enum(WORKER_LEDGER_SECTIONS).optional(), offset, ...workFilters });
  const sections = [...new Set([...LEDGER_SECTIONS, ...HOME_LEDGER_SECTIONS, ...project])];
  registry.register("ledger", ["homeKeeper", "questKeeper", ...WORKER_JOBS], {
    description: "Read the ledger. Filter work and page with nextOffset.",
    parameters: z.strictObject({ section: z.enum(sections).optional(), offset, questId: z.string().min(1).optional(), ...workFilters }),
    execute({ section, offset = 0, questId, ...filters }, { threadId }) {
      if (!quests) throw new Error("Tavern quests are not loaded.");
      if (section === "work" || section === "progress" || section === "forge") {
        if (home?.isCurrent(threadId) && questId) return quests.projectLedger(questId as QuestId, section, offset, filters);
        if (questId) throw new Error("Read your own quest ledger.");
        return quests.ledger(threadId, section, offset, filters);
      }
      if (home?.isCurrent(threadId)) {
        if (section && !HOME_LEDGER_SECTIONS.includes(section as HomeLedgerSection)) throw new Error("Home sees standings, ravens, its own held acts and wakes, plans, notes and charters.");
        return home.ledger(threadId, section as HomeLedgerSection ?? "standing", offset, questId as QuestId | undefined);
      }
      if (questId || (section && section !== "standing" && section !== "charter" && !LEDGER_SECTIONS.includes(section as LedgerSection))) throw new Error("Read a section of your own quest ledger.");
      return quests.ledger(threadId, section as LedgerSection | "standing" | "charter" ?? "plan", offset);
    },
  }, [{ roles: ["questKeeper"], parameters: local }, { roles: WORKER_JOBS, parameters: worker }]);
}
