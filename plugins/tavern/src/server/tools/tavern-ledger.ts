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
  const kind = z.string().min(1).optional();
  const project = ["work", "progress", "forge"] as const;
  const local = z.strictObject({ section: z.enum([...LEDGER_SECTIONS, "standing", "charter", ...project]).optional(), offset, kind, ...workFilters });
  const worker = z.strictObject({ section: z.enum(WORKER_LEDGER_SECTIONS).optional(), offset, ...workFilters });
  const homeSections = [...HOME_LEDGER_SECTIONS, ...project] as const;
  const sections = [...new Set([...LEDGER_SECTIONS, ...homeSections])];
  const target = { questId: z.string().min(1).optional(), kind, ...workFilters };
  const homeStanding = 'Use section: "standing" to find a questId. Pass it with plan, notes, history, work, progress or forge, or with charter for an outpost.';
  registry.register("ledger", ["homeKeeper", "questKeeper", ...WORKER_JOBS], {
    description: "History: kind. Forge: query as item ID. Page with nextOffset.",
    parameters: z.strictObject({ section: z.enum(sections).optional(), offset, ...target }),
    execute({ section, offset = 0, questId, kind, ...filters }, { threadId }) {
      if (!quests) throw new Error("Tavern quests are not loaded.");
      if (kind && section !== "history") throw new Error("Use kind with the history section.");
      if (section === "work" || section === "progress" || section === "forge") {
        if (home?.isCurrent(threadId)) {
          if (!questId) throw new Error(homeStanding);
          return quests.projectLedger(questId as QuestId, section, offset, filters);
        }
        if (questId) throw new Error("Read your own quest ledger.");
        return quests.ledger(threadId, section, offset, filters);
      }
      if (home?.isCurrent(threadId)) {
        if (section && !HOME_LEDGER_SECTIONS.includes(section as HomeLedgerSection)) throw new Error(homeStanding);
        return home.ledger(threadId, section as HomeLedgerSection ?? "standing", offset, questId as QuestId | undefined, kind);
      }
      if (questId || (section && section !== "standing" && section !== "charter" && !LEDGER_SECTIONS.includes(section as LedgerSection))) throw new Error("Read a section of your own quest ledger.");
      return quests.ledger(threadId, section as LedgerSection | "standing" | "charter" ?? "plan", offset, { kind });
    },
  }, [
    { roles: ["questKeeper"], parameters: local },
    { roles: ["homeKeeper"], parameters: z.strictObject({ section: z.enum(homeSections).optional(), offset, ...target }) },
    { roles: WORKER_JOBS, parameters: worker },
  ]);
}
