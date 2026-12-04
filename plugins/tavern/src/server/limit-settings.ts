import { z } from "zod";
import { DEFAULT_WAKE_BYTES } from "../agents/wake.ts";
import { FIRST_LEDGER_LIMITS } from "../core/ledger.ts";

const bytes = (label: string, value: number, description: string, minimum = 1) => ({
  type: "number" as const, label: `Limits: ${label} (bytes)`, default: value, description,
  experimental_schema: z.number().int().min(minimum),
});

// BB's built-in configuration form is flat, so the prefix keeps these fields findable together.
export const LIMIT_SETTINGS = {
  wakeBytes: bytes("Wake packet limit", DEFAULT_WAKE_BYTES, "Maximum UTF-8 bytes in a wake, including its ledger pointer. A worker tell must fit without clipping.", 256),
  planItemBytes: bytes("Plan item limit", 4_000, "Maximum UTF-8 bytes in one plan item's text."),
  reportSummaryBytes: bytes("Report summary limit", 4_000, "Maximum UTF-8 bytes in a report summary."),
  reportEvidenceBytes: bytes("Evidence limit", 8_000, "Maximum UTF-8 bytes in report evidence or one done-when evidence field."),
  closeSummaryBytes: bytes("Close summary limit", 4_000, "Maximum UTF-8 bytes in each summary field when closing a quest."),
  ledgerPageBytes: bytes("Ledger page limit", 32_000, "Maximum UTF-8 bytes in a serialized ledger page. Larger pages are refused, never clipped."),
  handoffMessageBytes: bytes("Keeper handoff limit", FIRST_LEDGER_LIMITS.handoffMessageBytes, "Maximum UTF-8 bytes in a replacement Keeper's first message.", 256),
  handoffSectionBytes: bytes("Keeper handoff JSON section limit", FIRST_LEDGER_LIMITS.handoffSectionBytes, "Maximum UTF-8 bytes of JSON per handoff section. Only whole rows are included."),
};

export type Limits = Record<keyof typeof LIMIT_SETTINGS, number>;
export const limits = Object.fromEntries(Object.entries(LIMIT_SETTINGS).map(([key, field]) => [key, field.default])) as Limits;

export function requireBytes(label: string, text: string | undefined, limit: number): void {
  if (text !== undefined && Buffer.byteLength(text) > limit) {
    throw new Error(`${label} exceeds the limit of ${limit} bytes.`);
  }
}
