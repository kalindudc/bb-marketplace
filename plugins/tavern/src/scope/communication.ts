import { createHash } from "node:crypto";
import { messageTargetSchema, type CommunicationPreview, type SendTools } from "../shared/communication";
import type { ScopeCall } from "./engine";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const sendRulesDigest = (rules: SendTools | undefined) => digest(JSON.stringify(rules ?? []));
function match(pattern: string, name: string) {
  const text = name.toLowerCase(), [start, ...parts] = pattern.toLowerCase().split("*");
  if (!parts.length) return text === start;
  const end = parts.pop()!;
  if (!text.startsWith(start) || !text.endsWith(end) || text.length < start.length + end.length) return false;
  let offset = start.length;
  const limit = text.length - end.length;
  for (const part of parts) {
    const index = text.indexOf(part, offset);
    if (index < 0 || index + part.length > limit) return false;
    offset = index + part.length;
  }
  return true;
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
const own = (input: Record<string, unknown>, key: string) => Object.hasOwn(input, key) ? input[key] : undefined;
const bodyText = (value: unknown) => typeof value === "string" && value.length <= 256 * 1024 ? value : null;
export function readableTarget(value: unknown) {
  const parsed = messageTargetSchema.safeParse(value);
  return parsed.success && parsed.data === value ? parsed.data : null;
}
export const readableBody = (value: unknown) => bodyText(value);
type ToolCall = { tool: string; input: ScopeCall["input"] };
type NamedCall = Pick<ScopeCall, "toolName" | "input">;
const bareToolName = (tool: string) => tool.toLowerCase().replace(/^(?:mcp__tool_gateway__|tg_)/, "");

export function namedToolCalls(call: NamedCall): ToolCall[] {
  const proxies = ({ tool, input }: ToolCall, nested: boolean): ToolCall[] => {
    if (tool.toLowerCase() === "tg_call") {
      const target = own(input, "tool"), args = own(input, "args");
      return typeof target === "string" ? [{ tool: target, input: object(args) ? args : {} }] : [];
    }
    const args = own(input, "arguments"), params = own(input, "params");
    const wrapped = object(args) ? args : undefined;
    const envelope = own(input, "method") === "tools/call" && object(params);
    const mcpName = envelope ? own(params, "name") : undefined;
    const mcpArgs = envelope ? own(params, "arguments") : undefined;
    const found = ["toolName", "tool", ...(wrapped ? ["name"] : [])].flatMap(key => {
      const target = own(input, key);
      return typeof target === "string" ? [{ tool: target, input: wrapped ?? input }] : [];
    });
    if (typeof mcpName === "string") found.push({ tool: mcpName, input: object(mcpArgs) ? mcpArgs : {} });
    const result = [...found];
    if (nested) {
      for (const inner of found) if (inner.input !== input) result.push(...proxies(inner, false));
      if (wrapped && !found.some(inner => inner.input === wrapped)) result.push(...proxies({ tool: "", input: wrapped }, false));
    }
    return result;
  };
  const direct = { tool: call.toolName, input: call.input };
  return [direct, ...proxies(direct, true)];
}

function literalRecipient(value: unknown): string | null {
  if (!Array.isArray(value)) return readableTarget(value);
  return value.length > 0 && value.every(item => readableTarget(item) !== null) ? readableTarget(value.join(", ")) : null;
}
function builtInCommunication({ tool, input }: ToolCall): { act: CommunicationPreview["act"]; target: string | null } | undefined {
  const name = bareToolName(tool);
  if (name === "slack_send_message_to_self") return { act: "send", target: "Your Slack inbox" };
  const slackDraft = /^(?:slack_(?:send_message_draft|(?:create|update)_draft)|send_message_draft)$/.test(name);
  const slackSend = /^(?:(?:slack_)?(?:send|schedule|post)_message|slack_(?:send|schedule|post))$/.test(name);
  if (slackSend || slackDraft) {
    const target = readableTarget(own(input, "channel_id") ?? own(input, "channel") ?? own(input, "target"))
      ?? literalRecipient(own(input, "user_ids"));
    return { act: slackDraft ? "draft" : "send", target };
  }
  const emailDraft = /^(?:(?:gws_)?gmail_(?:(?:create|update)_draft|draft_(?:create|update))|(?:create|update)_(?:email_)?draft)$/.test(name);
  const emailSend = /^(?:(?:gws_)?gmail_(?:send(?:_message|_email|_draft)?|(?:message|draft)_send)|(?:email_send|send_email))$/.test(name);
  if (emailSend || emailDraft) return { act: emailDraft ? "draft" : "send", target: literalRecipient(own(input, "to") ?? own(input, "recipients") ?? own(input, "recipient")) };
}

export function namedCommunication(rules: SendTools | undefined, call: NamedCall): CommunicationPreview | undefined {
  const matched = namedToolCalls(call).flatMap(candidate => {
    const builtIn = builtInCommunication(candidate);
    const configured = (rules ?? []).flatMap(rule => rule.pattern && match(rule.pattern, candidate.tool) ?
      [{ ...candidate, act: rule.act, floor: false, target: rule.targetKey === undefined ? null : readableTarget(own(candidate.input, rule.targetKey)) }] : []);
    if (builtIn) configured.unshift({ ...candidate, ...builtIn, floor: true });
    return configured;
  });
  const first = matched.find(item => item.act === "send") ?? matched[0];
  if (!first) return;
  const sameAct = matched.filter(item => item.act === first.act);
  const oneCall = sameAct.every(item => item.input === first.input && item.tool === first.tool);
  const targets = sameAct.map(item => item.target).filter(target => !first.floor || target !== null);
  let body = bodyText(["message", "text", "body"].map(key => own(first.input, key)).find(value => typeof value === "string"));
  const blocks = own(first.input, "blocks");
  if (first.floor && bareToolName(first.tool).startsWith("slack_") && blocks !== undefined) {
    try { body = Array.isArray(blocks) ? bodyText(JSON.stringify({ message: body, blocks }, null, 2)) : null; }
    catch { body = null; }
  }
  return { act: first.act, tool: first.tool.slice(0, 200), target: oneCall && targets.every(target => target === targets[0]) ? targets[0] ?? null : null, body };
}
function canonical(value: unknown, depth = 0): unknown {
  if (depth > 32) throw new Error("Tool arguments are too deeply nested for an exact receipt");
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return ["array", value.map(item => canonical(item, depth + 1))];
  if (object(value)) return ["object", Object.keys(value).sort().map(key => [key, canonical(value[key], depth + 1)])];
  throw new Error("Tool arguments cannot be matched as JSON");
}
export function communicationCallDigest(call: Pick<ScopeCall, "toolName" | "input" | "cwd">): string | null {
  try { return digest(JSON.stringify([call.toolName, ["bash", "Bash"].includes(call.toolName) ? call.cwd : null, canonical(call.input)])); }
  catch { return null; }
}
