import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { DEFAULT_ASK_TEXT_BYTES } from "../../core/ask.ts";
import { alwaysAskKinds, DEFAULT_ALWAYS_ASK, HELD_KINDS } from "../../core/held-acts.ts";
import { guardLimits } from "../../guard/limits.ts";
import { QUEST_SETTINGS } from "../quest-settings.ts";
import { WORKER_SETTINGS } from "../worker-settings.ts";
import { LIMIT_SETTINGS, limits } from "../limit-settings.ts";

export function readGuardSettings(bb: BbPluginApi) {
  const settings = bb.settings.define({
    ...QUEST_SETTINGS,
    ...WORKER_SETTINGS,
    ...LIMIT_SETTINGS,
    askTextBytes: {
      type: "number", label: "Ask text limit (bytes)", default: DEFAULT_ASK_TEXT_BYTES,
      description: "Maximum UTF-8 bytes per Keeper draft field (question, why, meanwhile, option label or detail). A longer field is refused so the Keeper shortens it.",
      experimental_schema: z.number().int().min(100),
    },
    alwaysAsk: {
      type: "string", label: "Always ask me", default: DEFAULT_ALWAYS_ASK,
      description: "Comma-separated kinds: send, production, merge, credential. Production and shared-state writes always need your card.",
      experimental_schema: z.string().refine((value) => alwaysAskKinds(value)
        .every((kind) => HELD_KINDS.some((item) => item === kind)), "Use send, production, merge or credential."),
    },
    pauseStopTimeoutMs: {
      type: "number", label: "Pause stop timeout (ms)", default: guardLimits.pauseStopTimeoutMs,
      description: "How long a pause waits for BB to confirm stops before you can resume from a client.",
      experimental_schema: z.number().int().positive(),
    },
    callReceiptBytes: {
      type: "number", label: "Guard call receipt log size (bytes)", default: guardLimits.callReceiptBytes,
      description: "Rotate a thread's local call receipts at this size. Keep the previous log and never split a receipt.",
      experimental_schema: z.number().int().positive(),
    },
    prLookupTimeoutMs: {
      type: "number", label: "Pull request lookup timeout (ms)", default: guardLimits.prLookupTimeoutMs,
      description: "Time allowed for each read-only GitHub lookup. An unresolved merge stays held.",
      experimental_schema: z.number().int().positive(),
    },
  });
  let value = { ...guardLimits, ...limits, alwaysAsk: HELD_KINDS.join(", "), houseRules: "", askTextBytes: DEFAULT_ASK_TEXT_BYTES };
  // Subscribe before loading so a concurrent edit cannot be overwritten by a stale read.
  let updated = false;
  settings.onChange((next) => { updated = true; value = next; });
  void settings.get().then((initial) => { if (!updated) value = initial; })
    .catch((error: unknown) => bb.log.error(`Tavern could not load settings: ${String(error)}`));
  return Object.assign(() => value, { quests: () => settings.get() });
}
