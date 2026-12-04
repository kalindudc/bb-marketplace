import { PLAN_SECTIONS, type Plan } from "./plan.ts";
import type { Quest } from "./quest.ts";
import { withinBytes } from "./text.ts";

export const LEDGER_SECTIONS = ["plan", "asks", "held", "workers", "verdicts", "history"] as const;
export type LedgerSection = typeof LEDGER_SECTIONS[number];
export const LEDGER_PAGE_SIZE = 20;

export function ledgerPage<T>(rows: T[], offset: number, size: number) {
  return { items: rows.slice(0, size), nextOffset: rows.length > size ? offset + size : null };
}

export function firstLedgerMessage(
  quest: Quest, plan: Plan, sections: Partial<Record<Exclude<LedgerSection, "plan">, unknown[]>> = {},
): string {
  const notes = plan.notes.map(({ text }) => text).join("\n");
  const details = PLAN_SECTIONS.filter((section) => section !== "notes").map((section) =>
    `${section}:\n${plan[section].map(({ id, text }) => `${id}: ${text}`).join("\n")}`);
  return withinBytes([
    `You hold Tavern quest ${quest.questId}. Read its ledger for current decisions and open work.`,
    `Keeper notes:\n${notes}`,
    `Goal:\n${withinBytes(quest.mandate, 1_000)}`,
    ...Object.entries(sections).filter(([, rows]) => rows.length > 0)
      .map(([section, rows]) => `${section}: ${withinBytes(JSON.stringify(rows), 500)}`),
    ...details,
  ].join("\n\n"), 6_000);
}
