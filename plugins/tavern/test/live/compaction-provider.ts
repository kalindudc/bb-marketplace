// @ts-nocheck: Pi resolves its own extension API modules at runtime.
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { appendFileSync } from "node:fs";

const readText = ({ content } = {}) => typeof content === "string" ? content
  : content?.filter(part => part.type === "text").map(part => part.text).join("\n") ?? "";
const LOSSY_SUMMARY = "## Goal\nContinue the task.\n\n## Progress\n### Done\n- Some work was done.\n\n## Next Steps\n1. Continue.\n";

export default function (pi) {
  let n = 0;
  pi.registerProvider("compaction-fixture", {
    baseUrl: "http://127.0.0.1:1", apiKey: "fixture-only-key", api: "compaction-fixture",
    models: [{ id: "scripted", name: "Scripted compaction test", input: ["text"], reasoning: false,
      contextWindow: 32_000, maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
      const messages = context.messages.filter(({ role }) => role !== "system");
      const userIdx = messages.findLastIndex(({ role }) => role === "user");
      const lastText = userIdx < 0 ? "" : readText(messages[userIdx]);
      const results = messages.slice(userIdx + 1).filter(({ role }) => role === "toolResult");
      const summary = /<conversation>|# Conversation\n\[User\]|# Conversation \[User\]/.test(lastText);
      const history = messages.map(message => readText(message)).filter(text => !text.startsWith("RESUME src=")).join("\n");
      const compacted = history.includes("Continue the task.");
      const blocks = context.messages.filter(row => row.role === "system" && readText(row).startsWith("TAVERN STANDING")).map(readText);
      const standing = blocks.at(-1);
      const wake = lastText.includes("\n\nTavern quest ");
      const approvalWake = wake && /Act [a-f0-9-]+ is approved/.test(lastText);
      let action, reply = "Fixture turn complete.";
      if (summary) reply = LOSSY_SUMMARY;
      else if (lastText.startsWith("fixture-call ")) {
        const command = JSON.parse(lastText.slice("fixture-call ".length));
        if (!results.length) action = command;
        else if (command.name === "bash" && results.length === 1) {
          const digest = /lab_grant with digest ([a-f0-9]{64})/.exec(readText(results[0]))?.[1];
          if (digest) action = { name: "lab_grant", arguments: { digest } };
        }
      } else if ((wake || lastText === "fixture-resume") && compacted) {
        const field = pattern => pattern.exec(standing ?? "")?.[1];
        reply = `RESUME src=${standing ? "standing" : "none"} now=${field(/^Now: (.*)$/m)} | next=${field(/^Next: (.*)$/m)} | dw=${field(/Done when:\n- (.*)/)} | note=${field(/Your notes:\n- (.*)/)} | ask=${field(/Open asks:\n- (.*)/)}`;
        if (approvalWake && !results.length) {
          const invocation = /Approved for this thread:[^\n]*\n- [^:]+: (\{[^\n]+\})/.exec(standing ?? "")?.[1];
          if (invocation) {
            const { toolName, input } = JSON.parse(invocation);
            action = { name: toolName, arguments: input };
          }
        }
      }
      appendFileSync(process.env.COMPACTION_LOG, JSON.stringify({
        threadId: process.env.BB_THREAD_ID, kind: summary ? "summary" : "turn",
        lastText: lastText.slice(0, 250), approvalWake, compacted, historyHasStep: history.includes("Step 2:"),
        blocks: blocks.length, standing, recoveryCalls: results.length, reply,
      }) + "\n");
      const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
        usage, content: [], stopReason: action ? "toolUse" : "stop" };
      stream.push({ type: "start", partial: message });
      if (action) {
        const call = { type: "toolCall", id: `compact-${Date.now()}-${++n}`, ...action };
        message.content.push(call);
        stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: message });
      } else {
        message.content.push({ type: "text", text: reply });
        stream.push({ type: "text_start", contentIndex: 0, partial: message });
        stream.push({ type: "text_delta", contentIndex: 0, delta: reply, partial: message });
        stream.push({ type: "text_end", contentIndex: 0, content: reply, partial: message });
      }
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
      return stream;
    },
  });
}
