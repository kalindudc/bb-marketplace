import type { Json, ToolInput } from "./act.ts";

export function option(args: readonly string[], ...names: string[]): string | undefined {
  let value: string | undefined;
  for (const [i, arg] of args.entries()) {
    if (arg === "--") break;
    for (const name of names) {
      if (arg === name) value = args[i + 1];
      else if (arg.startsWith(`${name}=`)) value = arg.slice(name.length + 1);
      else if (/^-[^-]$/.test(name) && arg.startsWith(name)) value = arg.slice(name.length);
    }
  }
  return value;
}

export function positionals(args: readonly string[], valueFlags: readonly string[]): string[] {
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") return [...words, ...args.slice(i + 1)];
    if (valueFlags.includes(arg)) i++;
    else if (!arg.startsWith("-")) words.push(arg);
  }
  return words;
}

export function githubApiPath(args: readonly string[]): string | undefined {
  return positionals(args, ["-X", "--method", "-f", "-F", "--field", "--raw-field", "--input", "-H", "--header", "-q", "--jq", "-t", "--template"])[0];
}

export function githubApiMethod(args: readonly string[]): string {
  return option(args, "-X", "--method")?.toUpperCase()
    ?? (args.some((arg) => /^(?:-f|-F|--field|--raw-field|--input)/.test(arg)) ? "POST" : "GET");
}

export function githubApiField(args: readonly string[], name: string): string | undefined {
  const flags = ["-f", "-F", "--field", "--raw-field"];
  if (option(args, "--input") !== undefined) return;
  let value: string | undefined;
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    for (const flag of flags) {
      const arg = args[i];
      const field = arg === flag ? args[++i] : arg.startsWith(`${flag}=`) ? arg.slice(flag.length + 1)
        : /^-[fF]$/.test(flag) && arg.startsWith(flag) ? arg.slice(flag.length) : undefined;
      if (field?.startsWith(`${name}=`)) value = field.slice(name.length + 1);
      if (field !== undefined || arg === flag) break;
    }
  }
  return value;
}

export function githubPrSelector(args: readonly string[], ...extra: string[]): string {
  return positionals(args, ["-R", "--repo", "-b", "--body", "-F", "--body-file", "--add-reviewer", "--remove-reviewer",
    "--match-head-commit", "--subject", "-t", "--title", "--author-email", ...extra])[0]
    ?? "current pull request";
}

export function githubTarget(repository: string | undefined, selector: string): string {
  return repository && !selector.startsWith("https://") ? `${repository}#${selector}` : selector;
}

export function sendCommandTarget(program: string, args: readonly string[]): string | undefined {
  if (program === "gh") {
    const [group, action] = positionals(args, ["-R", "--repo"]);
    if ((group === "pr" || group === "issue") && (
      action === "comment" && !args.includes("--delete-last")
      || ["close", "reopen"].includes(action) && option(args, "--comment", "-c") !== undefined
      || group === "pr" && (["review", "ready"].includes(action) && !args.includes("--undo")
        || ["edit", "create"].includes(action) && option(args, "--add-reviewer", "--reviewer", "-r") !== undefined)
    )) {
      const subargs = args.slice(args.indexOf(action) + 1);
      const valueFlags = ["close", "reopen"].includes(action) ? ["-c", "--comment"] : [];
      return githubTarget(option(args, "-R", "--repo"), githubPrSelector(subargs, ...valueFlags));
    }
    if (group === "api") {
      const apiArgs = args.slice(args.indexOf("api") + 1);
      if (!["POST", "PATCH", "PUT"].includes(githubApiMethod(apiArgs))) return;
      const endpoint = githubApiPath(apiArgs);
      const match = /^\/?repos\/([^/]+\/[^/]+)\/(?:issues\/([^/]+)\/comments|pulls\/([^/]+)\/(?:reviews|comments|requested_reviewers))(?:\/[^/?]+)?(?:\?|$)/.exec(endpoint ?? "");
      if (match) return `${match[1]}#${match[2] ?? match[3]}`;
      const comment = /^\/?repos\/([^/]+\/[^/]+)\/(?:issues|pulls)\/comments\/([^/?]+)(?:\?|$)/.exec(endpoint ?? "");
      if (comment) return `${comment[1]} comment ${comment[2]}`;
      if (endpoint === "graphql" && args.some((arg) => /\bmutation\b[\s\S]*\b(?:addComment|updateIssueComment|addPullRequestReview|submitPullRequestReview|addPullRequestReviewComment|requestReviews|markPullRequestReadyForReview)\b/.test(arg))) return "GitHub GraphQL";
    }
  }
  if (program === "slack" && args[0] === "write" && ["message", "reply"].includes(args[1])) return args[2] ?? "Slack";
  if (program === "tg" && args[0] === "call" && args[1]) return gatewaySendTarget(args[1], args.slice(2));
  if (program === "bb" && args[1] === "call" && args[2]) return gatewaySendTarget(args[2], args.slice(3));
  if (program === "mcporter" && args[0] === "call" && args[1]) {
    const name = args[1].slice(args[1].lastIndexOf(".") + 1);
    return gatewaySendTarget(name, args.slice(2));
  }
  if (program === "agent-slack" && ["send", "reply"].includes(args[0])) return args[1] ?? "Slack";
  if (["slack", "slack-cli", "slack-send", "gmail", "mail-send"].includes(program)) {
    const [group, action, recipient] = positionals(args, ["--channel", "--recipient", "--to", "--body", "--message", "--text", "--subject"]);
    if (program.endsWith("-send") || ["send", "post", "schedule"].includes(group)
      || ["chat", "message", "messages"].includes(group) && ["send", "post", "schedule"].includes(action)
      || ["draft", "drafts"].includes(group) && ["create", "update", "send"].includes(action)) {
      return option(args, "--channel", "--recipient", "--to") ?? recipient ?? (args[1]?.startsWith("-") ? undefined : action) ?? program;
    }
  }
  if (["mail", "mailx", "sendmail", "mutt"].includes(program)) {
    if (args.some((arg) => /^(?:-f|-H|-p|-q|-bp|-bv)(?:$|[^-])/.test(arg))) return;
    const recipients = positionals(args, ["-s", "-r", "-a", "-c", "-b", "-F"]);
    if (recipients.length || program === "sendmail" && args.includes("-t")) return recipients.join(", ") || program;
  }
}

function object(value: Json | undefined): value is ToolInput {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function gatewaySendTarget(name: string, args: readonly string[]): string | undefined {
  const json = args.find((arg) => arg.trimStart().startsWith("{"));
  if (json) {
    try {
      const parsed = JSON.parse(json) as Json;
      if (object(parsed)) return sendToolTarget(name, parsed);
    } catch { /* an unparsed payload still holds a recognized send */ }
  }
  const fields = Object.fromEntries(args.flatMap((arg) => {
    const match = /^([\w_]+)[:=]([\s\S]*)$/.exec(arg);
    return match ? [[match[1], match[2]]] : [];
  }));
  return sendToolTarget(name, fields);
}

function recipient(values: readonly (Json | undefined)[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value) return value;
    if (Array.isArray(value) && value.length && value.every((item) => typeof item === "string")) return value.join(", ");
  }
}

export function sendToolArgs(toolName: string, input: ToolInput) {
  const proxied = toolName === "tg_call" && typeof input.tool === "string";
  const fallback = proxied ? input.tool as string : toolName;
  return {
    name: fallback.toLowerCase().replace(/^(?:mcp__tool_gateway__|tg_|lab_)/, ""),
    args: proxied ? (object(input.args) ? input.args : {}) : input,
    fallback,
  };
}

export function sendToolTarget(toolName: string, input: ToolInput): string | undefined {
  const { name, args, fallback } = sendToolArgs(toolName, input);
  if (/^slack_(?:send(?:_message(?:_draft)?)?|schedule_message|post_message|(?:create|update)_draft)$/.test(name)) {
    return recipient([args.channel_id, args.channel, args.target, args.user_ids]) ?? fallback;
  }
  if (/^(?:(?:gws_)?gmail_(?:send(?:_message|_email|_draft)?|(?:message|draft)_send|(?:create|update)_draft|draft_(?:create|update))|email_send|send_email)$/.test(name)) {
    return recipient([args.to, args.recipients, args.recipient]) ?? fallback;
  }
}
