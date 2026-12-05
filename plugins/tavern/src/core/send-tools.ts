import { z } from "zod";
import type { Json, ToolInput } from "./act.ts";
import { flagsMatch, option, positionals } from "./argv.ts";
import { argvPrefix, cliFlag, escapeRegex } from "./forge-profile.ts";

export const sendCommandsSchema = z.array(z.strictObject({
  prefix: argvPrefix, kind: z.enum(["send", "merge"]).optional(),
  targetFlags: z.array(cliFlag).optional(), bodyFlags: z.array(cliFlag).optional(),
  targetIndex: z.number().int().nonnegative().optional(), proxy: z.boolean().optional(),
}));
export const sendToolsSchema = z.array(z.union([
  z.strictObject({ pattern: z.string().regex(/^[\w*-]+$/), targetFields: z.array(z.string()).optional(), bodyFields: z.array(z.string()).optional() }),
  z.strictObject({ pattern: z.string().regex(/^[\w*-]+$/), nameField: z.string().min(1), argsField: z.string().min(1) }),
  z.strictObject({ pattern: z.string().regex(/^[\w*-]+$/), stripPrefix: z.string().min(1) }),
]));
export type SendCommands = z.output<typeof sendCommandsSchema>;
export type SendTools = z.output<typeof sendToolsSchema>;

function object(value: Json | undefined): value is ToolInput {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function proxyCommand(name: string, args: readonly string[], tools: SendTools): string | undefined {
  const json = args.find((arg) => arg.trimStart().startsWith("{"));
  if (json) {
    try {
      const parsed = JSON.parse(json) as Json;
      if (object(parsed)) return sendToolTarget(name, parsed, tools);
    } catch { /* an unparsed payload still holds a recognized send */ }
  }
  const fields = Object.fromEntries(args.flatMap((arg) => {
    const match = /^([\w_]+)[:=]([\s\S]*)$/.exec(arg);
    return match ? [[match[1], match[2]]] : [];
  }));
  return sendToolTarget(name, fields, tools);
}

function commandRule(program: string, args: readonly string[], commands: SendCommands) {
  return commands.filter(rule => rule.prefix.split(" ").every((word, i) => [program, ...args][i] === word))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
}

export function sendCommand(program: string, args: readonly string[], commands: SendCommands = [], tools: SendTools = []) {
  const rule = commandRule(program, args, commands);
  if (rule) {
    const tail = args.slice(rule.prefix.split(" ").length - 1);
    const name = tail[0];
    const target = rule.proxy
      ? name && proxyCommand(name, tail.slice(1), tools)
      : option(tail, ...(rule.targetFlags ?? [])) ?? (rule.targetIndex === undefined ? undefined : tail[rule.targetIndex]) ?? rule.prefix;
    if (target) return { kind: rule.kind ?? "send", target } as const;
    return;
  }
  if (program === "mcporter" && args[0] === "call" && args[1]) {
    const name = args[1].slice(args[1].lastIndexOf(".") + 1);
    const target = proxyCommand(name, args.slice(2), tools);
    if (target) return { kind: "send", target } as const;
  }
  if (["mail", "mailx", "sendmail", "mutt"].includes(program)) {
    if (args.some((arg) => /^(?:-f|-H|-p|-q|-bp|-bv)(?:$|[^-])/.test(arg))) return;
    const recipients = positionals(args, ["-s", "-r", "-a", "-c", "-b", "-F"]);
    if (recipients.length || program === "sendmail" && args.includes("-t")) {
      return { kind: "send", target: recipients.join(", ") || program } as const;
    }
  }
}

export function sendCommandBody(program: string, args: readonly string[], commands: SendCommands, target: string) {
  const rule = commandRule(program, args, commands);
  if (!rule?.targetFlags?.length || !rule.bodyFlags?.length || rule.proxy || rule.kind === "merge") return;
  const tail = args.slice(rule.prefix.split(" ").length - 1);
  const fields = [...rule.targetFlags, ...rule.bodyFlags];
  const body = option(tail, ...rule.bodyFlags);
  if (body?.trim() && option(tail, ...rule.targetFlags) === target && flagsMatch([...tail, "_"], fields)) return body;
}

const matches = (pattern: string, name: string) =>
  new RegExp("^" + pattern.split("*").map(escapeRegex).join(".*") + "$", "i").test(name);
function sendToolFields(toolName: string, input: ToolInput, rules: SendTools) {
  let name = toolName.toLowerCase().replace(/^(?:mcp__[\w-]+?__|lab_)/, ""), args = input;
  const proxy = rules.find(rule => "nameField" in rule && (matches(rule.pattern, name) || matches(rule.pattern, toolName)));
  if (proxy && "nameField" in proxy && typeof args[proxy.nameField] === "string") {
    name = (args[proxy.nameField] as string).toLowerCase().replace(/^mcp__[\w-]+?__/, "");
    const payload = args[proxy.argsField];
    args = object(payload) ? payload : {};
  }
  const alias = rules.find(rule => "stripPrefix" in rule && matches(rule.pattern, name) && name.startsWith(rule.stripPrefix));
  if (alias && "stripPrefix" in alias) name = name.slice(alias.stripPrefix.length);
  const configured = rules.find(rule => !("nameField" in rule) && !("stripPrefix" in rule) && matches(rule.pattern, name));
  if (configured && !("nameField" in configured) && !("stripPrefix" in configured)) {
    return { args, targets: configured.targetFields ?? [], bodies: configured.bodyFields ?? [] };
  }
  const bodies = ["text", "body", "message"];
  if (/^slack_(?:send(?:_message(?:_draft)?)?|schedule_message|post_message|reply_to_thread|(?:create|update)_draft)$/.test(name)) {
    return { args, targets: ["channel_id", "channel", "target", "user_ids"], bodies };
  }
  if (/^(?:gmail_(?:send(?:_message|_email|_draft)?|(?:message|draft)_send|(?:create|update)_draft|draft_(?:create|update))|email_send|send_email)$/.test(name)) {
    return { args, targets: ["to", "recipients", "recipient", "target"], bodies };
  }
}

export function sendToolTarget(toolName: string, input: ToolInput, rules: SendTools = []): string | undefined {
  const matched = sendToolFields(toolName, input, rules);
  if (!matched) return;
  for (const key of matched.targets) {
    const value = matched.args[key];
    if (typeof value === "string" && value) return value;
    if (Array.isArray(value) && value.length && value.every(item => typeof item === "string")) return value.join(", ");
  }
  return toolName;
}

export function sendToolBody(toolName: string, input: ToolInput, rules: SendTools, target: string) {
  const matched = sendToolFields(toolName, input, rules);
  if (!matched) return;
  const { args, targets, bodies } = matched;
  if (targets.filter(key => Object.hasOwn(args, key)).length !== 1 || !targets.some(key => args[key] === target)) return;
  if (Object.keys(args).some(key => !targets.includes(key) && !bodies.includes(key))) return;
  const provided = bodies.filter(key => Object.hasOwn(args, key));
  const body = args[provided[0]];
  if (provided.length === 1 && typeof body === "string" && body.trim()) return body;
}
