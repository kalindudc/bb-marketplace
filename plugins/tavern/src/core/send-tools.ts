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

export function githubPrSelector(args: readonly string[]): string {
  return positionals(args, ["-R", "--repo", "-b", "--body", "-F", "--body-file", "--add-reviewer", "--remove-reviewer", "--match-head-commit", "--subject", "-t", "--title", "--author-email"])[0]
    ?? "current pull request";
}

export function githubTarget(repository: string | undefined, selector: string): string {
  return repository && !selector.startsWith("https://") ? `${repository}#${selector}` : selector;
}

export function sendCommandTarget(program: string, args: readonly string[]): string | undefined {
  if (program === "gh") {
    const [group, action] = positionals(args, ["-R", "--repo"]);
    if (group === "pr" && (["comment", "review", "ready"].includes(action) && !args.includes("--undo") && !args.includes("--delete-last")
      || ["edit", "create"].includes(action) && option(args, "--add-reviewer", "--reviewer", "-r") !== undefined)) {
      const subargs = args.slice(args.indexOf(action) + 1);
      return githubTarget(option(args, "-R", "--repo"), githubPrSelector(subargs));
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
  if (name === "slack_send_message_to_self") return "Your Slack inbox";
  if (/^slack_(?:send(?:_message(?:_draft)?)?|schedule_message|post_message|(?:create|update)_draft)$/.test(name)) {
    return recipient([args.channel_id, args.channel, args.target, args.user_ids]) ?? fallback;
  }
  if (/^(?:(?:gws_)?gmail_(?:send(?:_message|_email|_draft)?|(?:message|draft)_send|(?:create|update)_draft|draft_(?:create|update))|email_send|send_email)$/.test(name)) {
    return recipient([args.to, args.recipients, args.recipient]) ?? fallback;
  }
}
