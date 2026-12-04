import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { alwaysAskKinds, DEFAULT_ALWAYS_ASK, HELD_KINDS } from "../../core/held-acts.ts";

export function readAlwaysAskSetting(bb: BbPluginApi) {
  const settings = bb.settings.define({
    alwaysAsk: {
      type: "string", label: "Always ask me", default: DEFAULT_ALWAYS_ASK,
      description: "Comma-separated kinds: send, production, merge, credential. Production and shared-state writes always need your card.",
      experimental_schema: z.string().refine((value) => alwaysAskKinds(value)
        .every((kind) => HELD_KINDS.some((item) => item === kind)), "Use send, production, merge or credential."),
    },
  });
  let value = HELD_KINDS.join(", ");
  // Subscribe before loading so a concurrent edit cannot be overwritten by a stale read.
  let updated = false;
  settings.onChange((next) => { updated = true; value = next.alwaysAsk; });
  void settings.get().then((initial) => { if (!updated) value = initial.alwaysAsk; })
    .catch((error: unknown) => bb.log.error(`Tavern could not load Always ask me: ${String(error)}`));
  return () => value;
}
