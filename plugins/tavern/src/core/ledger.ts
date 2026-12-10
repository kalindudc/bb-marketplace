import { AGENT_BUDGET } from "../agents/budget.ts";
import { PLAN_SECTIONS, type Plan } from "./plan.ts";
import type { Quest } from "./quest.ts";
import { withinBytes } from "./text.ts";

export const LEDGER_SECTIONS = ["plan", "asks", "held", "workers", "verdicts", "history", "wakes", "notes"] as const;
export type LedgerSection = typeof LEDGER_SECTIONS[number];
// The sections a worker may read; readWorkerLedger and the work views enforce them.
export const WORKER_LEDGER_SECTIONS = ["plan", "asks", "held", "wakes", "charter", "work", "forge", "notes"] as const;
export const HOME_LEDGER_SECTIONS = ["standing", "plan", "notes", "charter", "ravens", "held", "wakes", "history"] as const;
export type HomeLedgerSection = typeof HOME_LEDGER_SECTIONS[number];
export const LEDGER_PAGE_SIZE = 20;
export const FIRST_LEDGER_LIMITS = { handoffMessageBytes: 6_000, handoffSectionBytes: 500 };

export function ledgerPage<T>(rows: T[], offset: number, size: number) {
  return { items: rows.slice(0, size), nextOffset: rows.length > size ? offset + size : null };
}

export function isReplacementPrompt(text: string, questId: Quest["questId"]): boolean {
  return /^You are [^\n]+, (?:the home Keeper|Keeper of “[^\n]+”), taking over from [^\n]+\. Read (?:the home standings|the quest ledger) for current /u.test(text) ||
    text.startsWith(`You hold Tavern quest ${questId}. Read its ledger for current decisions and open work.`);
}

type Handoff = { name: string; previousName: string; openJournal: string };
type NoteTitle = { owner: string; key: string; title: string };

function handoffNotes(notes: readonly NoteTitle[], limit: number) {
  if (!notes.length) return "";
  return withinBytes(`Member note titles (read as data):\n${notes.map(({ owner, key, title }) => `${owner}/${key}: ${title}`).join("\n")}`, limit);
}

function handoffHeading(quest: Quest, handoff?: Handoff) {
  const home = quest.kind === "home";
  const role = home ? "the home Keeper" : `Keeper of “${quest.name}”`;
  const next = home ? "Read the home standings for current work." : "Read the quest ledger for current decisions and open work.";
  return handoff ? `You are ${handoff.name}, ${role}, taking over from ${handoff.previousName}. ${next}` : `You are ${role}. ${next}`;
}

export function firstHomeMessage(quest: Quest, notes: Plan["notes"], open: Quest[], limits = FIRST_LEDGER_LIMITS,
  ravens?: { count: number; items: readonly { line: string }[] }, handoff?: Handoff, titles: readonly NoteTitle[] = []): string {
  const limit = Math.min(limits.handoffMessageBytes, AGENT_BUDGET.roles.homeKeeper.handoff);
  const heading = handoffHeading(quest, handoff) + "\n";
  const memo = notes.length ? `\nHome notes:\n${withinBytes(notes.map(({ id, text }) => `${id}: ${text}`).join("\n"), limits.handoffSectionBytes)}\n` : "";
  const waiting = ravens?.count
    ? `\nWaiting ravens (${ravens.count}; unverified leads). Read the ravens ledger section for the full inbox.\n` +
      withinBytes(ravens.items.map(({ line }) => `- ${line.replace(/\s+/g, " ")}`).join("\n"), limits.handoffSectionBytes) + "\n"
    : "";
  const memberNotes = handoff && handoffNotes(titles, limits.handoffSectionBytes);
  const header = `${heading}${memberNotes ? `\n${memberNotes}\n` : ""}${memo}${waiting}\nOpen quests and outposts (${open.length}):`;
  const remaining = limit - Buffer.byteLength(header);
  if (remaining < 4 || !open.length) return withinBytes(header, limit);
  const perLine = Math.floor(remaining / open.length) - 1;
  if (perLine < 4) return header;
  const lines = open.map(({ kind, name }) => withinBytes(`- ${name} (${kind})`, perLine));
  return [header, ...lines].join("\n");
}

export function firstLedgerMessage(
  quest: Quest, plan: Plan, sections: Record<string, string[]> = {},
  handoff?: Handoff,
  limits = FIRST_LEDGER_LIMITS, titles: readonly NoteTitle[] = [],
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

  add(handoffHeading(quest, handoff));
  add(`Goal:\n${withinBytes(quest.mandate, 1_000)}`);
  if (handoff && titles.length) {
    const room = Math.min(limits.handoffSectionBytes, limits.handoffMessageBytes - bytes - 2);
    if (room > 0) add(handoffNotes(titles, room));
  }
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
    let sectionBytes = 0;
    for (const row of rows) {
      const line = `- ${row}`;
      const size = Buffer.byteLength(line) + (sectionBytes ? 1 : 0);
      if (sectionBytes + size > limits.handoffSectionBytes ||
          !add(sectionBytes ? line : `${section}:\n${line}`, sectionBytes ? "\n" : "\n\n")) break;
      sectionBytes += size;
    }
  }
  return parts.join("");
}
