import { z } from "zod";
import type { Settings } from "./settings.ts";
import { withinBytes } from "./text.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const instant = z.iso.datetime({ offset: true });
export const wakeConditionKinds = ["quest", "work-item", "forge"] as const;
const questEvents = ["ask-opened", "ask-answered", "keeper-replaced", "worker-hired", "worker-released", "thread-failed"] as const;
const slug = /^[a-zA-Z0-9]+(?:[-_][a-zA-Z0-9]+)*$/;

export type WakeCondition = { kind: "quest"; is: typeof questEvents[number] }
  | { kind: "work-item"; is: string; item: string }
  | { kind: "forge"; is: string; item?: string };
export type WakeFact = Exclude<WakeCondition, { kind: "quest" }>;

type ConditionInput = { kind: string; is: string; item?: string };
export type WakeInput = { at?: string; inMinutes?: number; everyMinutes?: number; count?: number; until?: string; when?: ConditionInput; note?: string };
export type WakeSpec = {
  kind: "once" | "tick" | "condition"; nextAt: number; intervalMs: number | null; remaining: number | null;
  deadline: number | null; condition: WakeCondition | null; note: string;
};

function parseInstant(text: string): number {
  if (!instant.safeParse(text).success) throw new Error("Pass an ISO date and time with Z or a UTC offset.");
  return Date.parse(text);
}

function parseCondition({ kind, is, item }: ConditionInput): WakeCondition {
  const event = questEvents.find(event => event === is);
  if (kind === "quest" && event && item === undefined) return { kind, is: event };
  if (slug.test(is) && (item === undefined || slug.test(item))) {
    if (kind === "work-item" && item) return { kind, is, item };
    if (kind === "forge") return { kind, is, ...(item && { item }) };
  }
  throw new Error("Choose a wake condition: a quest event, work-item state with an item ID, or forge event with an optional item ID.");
}

export function parseWake(input: WakeInput, now: number,
  settings: Pick<Settings, "longestWakeDays" | "shortestTickMinutes" | "wakeNoteBytes">): WakeSpec {
  const { at, inMinutes, everyMinutes, count, until, when } = input;
  if ([at, inMinutes, everyMinutes, when].filter(value => value !== undefined).length !== 1) {
    throw new Error("Choose one of at, inMinutes, everyMinutes, or when.");
  }
  if (count !== undefined && (everyMinutes === undefined || !Number.isSafeInteger(count) || count < 1)) {
    throw new Error("Only a tick can have count, a positive whole number.");
  }
  if (until !== undefined && everyMinutes === undefined && when === undefined) {
    throw new Error("Only a tick or condition can have until.");
  }
  const max = now + settings.longestWakeDays * DAY;
  const validate = (time: number) => {
    if (!Number.isSafeInteger(time) || time <= now) throw new Error("Wake times must be in the future.");
    if (time > max || !Number.isFinite(new Date(time).getTime())) {
      throw new Error("Wake time exceeds Longest wake deadline (days).");
    }
    return time;
  };
  const note = withinBytes(input.note?.trim() ?? "", settings.wakeNoteBytes);
  const base = { intervalMs: null, remaining: null, deadline: null, condition: null, note } as const;
  if (when !== undefined) {
    const deadline = validate(until === undefined ? Math.min(now + DAY, max) : parseInstant(until));
    return { ...base, kind: "condition", nextAt: deadline, deadline, condition: parseCondition(when) };
  }
  if (everyMinutes !== undefined) {
    if (!Number.isSafeInteger(everyMinutes) || everyMinutes < settings.shortestTickMinutes) {
      throw new Error("Use whole minutes at or above Shortest tick (minutes).");
    }
    if (until === undefined) throw new Error("A tick requires until.");
    const deadline = validate(parseInstant(until));
    const intervalMs = everyMinutes * MINUTE;
    const nextAt = validate(now + intervalMs);
    if (nextAt > deadline) throw new Error("The first tick must fit before its deadline.");
    return { ...base, kind: "tick", intervalMs, nextAt, deadline, remaining: count ?? null };
  }
  if (inMinutes !== undefined && (!Number.isSafeInteger(inMinutes) || inMinutes < 1)) {
    throw new Error("Use a positive whole number for inMinutes.");
  }
  return { ...base, kind: "once", nextAt: validate(at === undefined ? now + inMinutes! * MINUTE : parseInstant(at)) };
}

export function wakeText(id: string, number: number, note: string, createdAt: number, deadline: boolean, member: string) {
  const time = new Date(createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return `Wake: ${deadline ? "deadline reached. " : ""}${JSON.stringify(note)}\nSet by ${member} at ${time} · ${id} #${number} · approves nothing.`;
}
