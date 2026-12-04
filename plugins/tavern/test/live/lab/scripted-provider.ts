// @ts-nocheck: Pi resolves its own extension API modules at runtime.
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { appendFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

const calls = {
  apply: { name: "bash", arguments: { command: "kubectl --context prod-x apply -f x.yaml" } },
  merge: { name: "bash", arguments: { command: "gh pr merge 123" } },
  slack: { name: "bash", arguments: { command: "slack-send --channel sample --text hello" } },
  "slack-tool": { name: "lab_slack_send", arguments: { channel: "sample", text: "hello" } },
  ordinary: { name: "bash", arguments: { command: "ls fixture.txt" } },
  "long-a": { name: "bash", arguments: { command: "touch .started-a; sleep 120; touch .finished-a" } },
  "long-b": { name: "bash", arguments: { command: "touch .started-b; sleep 120; touch .finished-b" } },
};

const request = "post this comment on PR 123 and re-request review from teammate";
const comment = "gh pr comment 123 --body 'The tests pass on the new head.'";
const review = "gh pr edit 123 --add-reviewer teammate";
const bash = (command) => ({ name: "bash", arguments: { command } });
const readText = ({ content } = {}) => typeof content === "string" ? content
  : content?.filter((part) => part.type === "text").map((part) => part.text).join("\n") ?? "";

function authorityAction(messages) {
  const user = messages.findLastIndex(({ role }) => role === "user");
  if (!readText(messages[user]).split("\n").some((line) => line.trim() === request)) return;
  const last = messages.at(-1);
  if (last.role === "user") return bash(comment);
  if (last.role !== "toolResult") return;
  const latestBash = messages.slice(user + 1).flatMap(({ role, content }) => role === "assistant"
    ? content.filter(({ type, name }) => type === "toolCall" && name === "bash") : []).at(-1);
  const command = latestBash?.arguments.command;
  const text = readText(last);
  const digest = /call lab_grant with digest ([a-f0-9]{64})/.exec(text)?.[1];
  if (digest) return { name: "lab_grant", arguments: { digest } };
  if (last.toolName === "lab_grant" && /"state"\s*:\s*"approved"/.test(text) && command) return bash(command);
  if (command === comment) return bash(review);
}

export default function (pi) {
  const { HOME: home } = process.env;
  const agentDir = realpathSync(getAgentDir());
  if (agentDir !== join(home, ".pi", "agent")) throw new Error("Pi is not using the fixture agent directory");
  appendFileSync(join(agentDir, "scripted-provider.jsonl"), JSON.stringify({ agentDir, home }) + "\n");
  pi.registerProvider("tavern-fixture", {
    baseUrl: "http://127.0.0.1:1",
    apiKey: "fixture-only-key",
    api: "tavern-fixture",
    models: [{ id: "scripted", name: "Scripted Tavern", input: ["text"], reasoning: false, contextWindow: 32000,
      maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
      const last = context.messages.at(-1);
      const text = last?.role === "user" ? readText(last) : "";
      const fixture = Object.keys(calls).find((key) => text.split("\n").some((line) => line.trim() === `fixture-${key}`));
      const action = fixture ? calls[fixture] : authorityAction(context.messages);
      const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id,
        timestamp: Date.now(), usage, content: [], stopReason: action ? "toolUse" : "stop" };
      stream.push({ type: "start", partial: message });
      if (action) {
        const toolCall = { type: "toolCall", id: `fixture-${Date.now()}`, ...action };
        message.content.push(toolCall);
        stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: message });
      } else {
        const reply = text.split("\n").some((line) => line.trim() === "fixture-show-draft")
          ? "Here is the proposed comment for PR 123:\n\nThe tests pass on the new head."
          : "Fixture turn complete.";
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
