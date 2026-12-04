import type { MessageDispatchHookContext } from "@get-bb/plugin-sdk";

type Provenance = "typed" | "relayed" | "plugin" | "reattempt";
type Attribution = Pick<MessageDispatchHookContext, "initiator" | "senderThreadId" | "originPluginId" | "origin">;

export interface DispatchRow {
  rowId: string | null;
  at: number | null;
  kind: Provenance;
  text: string;
}

function classify(row: Attribution, seen: boolean): Provenance {
  if (seen || row.initiator === "system") return "reattempt";
  if (row.originPluginId !== null || row.origin === "plugin") return "plugin";
  // App attribution is a candidate signal, not proof of human consent.
  if (row.initiator === "user" && row.senderThreadId === null && row.origin === "app") return "typed";
  return "relayed";
}

export function classifyDispatch(
  context: MessageDispatchHookContext, seen: (rowId: string) => boolean = () => false,
): DispatchRow[] {
  if (context.queuedMessages.length === 0) {
    const attribution = context.experimental_submission === null ? context : {
      ...context, originPluginId: context.experimental_submission.pluginId,
    };
    return [{ rowId: null, at: null, kind: classify(attribution, false), text: context.input.text }];
  }
  return context.queuedMessages.map((row) => ({
    rowId: row.id,
    at: row.createdAt,
    kind: classify(row, seen(row.id)),
    text: row.content.filter((block) => block.type === "text").map((block) => block.text).join("\n"),
  }));
}
