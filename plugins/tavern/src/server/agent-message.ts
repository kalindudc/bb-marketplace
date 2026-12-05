import type { BbPluginApi } from "@get-bb/plugin-sdk";

export type ThreadSend = BbPluginApi["sdk"]["threads"]["send"];

export async function sendAgentMessage(send: ThreadSend, threadId: string, parts: readonly string[], onFallback: () => void) {
  const input: Parameters<ThreadSend>[0]["input"] =
    parts.map(text => ({ type: "text", text, mentions: [], visibility: "agent-only" }));
  try {
    return await send({ threadId, mode: "steer-if-active", input });
  } catch (error) {
    // Retry only a refusal before dispatch. A timeout may already have delivered the steer.
    if (!(error instanceof Error)) throw error;
    const status = "status" in error ? error.status : undefined;
    const unsupported = "code" in error && error.code === "steer_unsupported" ||
      typeof status === "number" && [400, 409, 422, 501].includes(status) &&
      /Provider (?:does not support steering|cannot steer this turn)[.!]?(?:$|\n)/i.test(error.message);
    if (!unsupported) throw error;
    onFallback();
    return send({ threadId, mode: "queue-if-active", input });
  }
}
