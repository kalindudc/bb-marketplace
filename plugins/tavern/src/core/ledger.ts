import { PLAN_SECTIONS, type Plan } from "./plan.ts";
import type { Quest } from "./quest.ts";
import { withinBytes } from "./text.ts";

export const LEDGER_SECTIONS = ["plan", "asks", "held", "workers", "verdicts", "history"] as const;
export type LedgerSection = typeof LEDGER_SECTIONS[number];
export const LEDGER_PAGE_SIZE = 20;
export const FIRST_LEDGER_LIMITS = { handoffMessageBytes: 6_000, handoffSectionBytes: 500 };

export function ledgerPage<T>(rows: T[], offset: number, size: number) {
  return { items: rows.slice(0, size), nextOffset: rows.length > size ? offset + size : null };
}

export function firstLedgerHeading(questId: Quest["questId"]): string {
  return `You hold Tavern quest ${questId}. Read its ledger for current decisions and open work.`;
}

export function firstLedgerMessage(
  quest: Quest, plan: Plan, sections: Partial<Record<Exclude<LedgerSection, "plan">, unknown[]>> = {},
  handoff?: { name: string; previousThread: string; openJournal: string },
  limits = FIRST_LEDGER_LIMITS,
): string {
  const parts: string[] = [];
  let bytes = 0;
  function add(text: string, separator = "\n\n") {
    const chunk = (parts.length ? separator : "") + text;
    const size = Buffer.byteLength(chunk);
    if (bytes + size > limits.handoffMessageBytes) return false;
    parts.push(chunk);
    bytes += size;
    return true;
  }

  add(firstLedgerHeading(quest.questId));
  if (handoff) add(`Your Keeper name is ${handoff.name}. You are taking over from ${handoff.previousThread}.`);
  add(`Goal:\n${withinBytes(quest.mandate, 1_000)}`);
  for (const section of PLAN_SECTIONS) {
    const label = section === "notes" ? "Keeper notes" : section;
    let first = true;
    for (const { id, text } of plan[section]) {
      if (!add(first ? `${label}:\n${id}: ${text}` : `${id}: ${text}`, first ? "\n\n" : "\n")) break;
      first = false;
    }
  }
  if (handoff) {
    let journalBytes = 0;
    for (const line of (handoff.openJournal || "None").split("\n")) {
      const size = Buffer.byteLength(line) + (journalBytes ? 1 : 0);
      if (journalBytes + size > 1_200 ||
          !add(journalBytes ? line : `Previous Keeper's open journal:\n${line}`, journalBytes ? "\n" : "\n\n")) break;
      journalBytes += size;
    }
  }
  for (const [section, rows] of Object.entries(sections)) {
    const items: string[] = [];
    let jsonBytes = 2;
    for (const row of rows) {
      const json = JSON.stringify(row);
      const size = Buffer.byteLength(json) + (items.length ? 1 : 0);
      if (jsonBytes + size > limits.handoffSectionBytes ||
          bytes + Buffer.byteLength(`\n\n${section}: `) + jsonBytes + size > limits.handoffMessageBytes) break;
      items.push(json);
      jsonBytes += size;
    }
    if (items.length) add(`${section}: [${items.join(",")}]`);
  }
  return parts.join("");
}
