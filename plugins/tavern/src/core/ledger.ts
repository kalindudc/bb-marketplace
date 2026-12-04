import { PLAN_SECTIONS, type Plan } from "./plan.ts";
import type { Quest } from "./quest.ts";
import { withinBytes } from "./text.ts";

export const LEDGER_SECTIONS = ["plan", "asks", "held", "workers", "verdicts", "history"] as const;
export type LedgerSection = typeof LEDGER_SECTIONS[number];
export const LEDGER_PAGE_SIZE = 20;
const FIRST_MESSAGE_BYTES = 6_000;

export function ledgerPage<T>(rows: T[], offset: number, size: number) {
  return { items: rows.slice(0, size), nextOffset: rows.length > size ? offset + size : null };
}

export function firstLedgerHeading(questId: Quest["questId"]): string {
  return `You hold Tavern quest ${questId}. Read its ledger for current decisions and open work.`;
}

export function firstLedgerMessage(
  quest: Quest, plan: Plan, sections: Partial<Record<Exclude<LedgerSection, "plan">, unknown[]>> = {},
  handoff?: { name: string; previousThread: string; openJournal: string },
): string {
  const notes = plan.notes.map(({ text }) => text).join("\n");
  const details = PLAN_SECTIONS.filter((section) => section !== "notes").map((section) =>
    `${section}:\n${plan[section].map(({ id, text }) => `${id}: ${text}`).join("\n")}`);
  return withinBytes([
    firstLedgerHeading(quest.questId),
    ...(handoff ? [`Your Keeper name is ${handoff.name}. You are taking over from ${handoff.previousThread}.`] : []),
    `Goal:\n${withinBytes(quest.mandate, 1_000)}`,
    ...(handoff ? [`Previous Keeper's open journal:\n${withinBytes(handoff.openJournal || "None", 1_200)}`] : []),
    ...Object.entries(sections).filter(([, rows]) => rows.length > 0)
      .map(([section, rows]) => `${section}: ${withinBytes(JSON.stringify(rows), 500)}`),
    `Keeper notes:\n${withinBytes(notes, 1_000)}`,
    ...details,
  ].join("\n\n"), FIRST_MESSAGE_BYTES);
}
