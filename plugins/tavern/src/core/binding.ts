import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { ToolInput } from "./act.ts";
import { type HeldMatch } from "./held-acts.ts";
import { option, positionals, sendToolArgs } from "./send-tools.ts";

type Message = { text: string; lastAssistantText: string | null };
type Send = { name: "comment" | "review-request" | "review" | "ready" | "message"; body?: string; reviewers?: readonly string[] };
const hash = (text: string) => createHash("sha256").update(text.trim()).digest("hex");

// Automatic consent cannot cover expansions, process substitutions, wrappers, or redirections.
function literalShell(source: string): boolean {
  const word = /(?:[\w./:@+%=,-]+|'[^']*'|"[^"$`\\!]*"|[ \t]+)/y;
  let end = 0;
  while (word.exec(source)) end = word.lastIndex;
  return end === source.length;
}
const negative = /\b(?:do not|don['’]t|never|instead of|rather than|not yet|not now|hold off|cancel|would you be able to|once|after|when|if|unless|until|later|tomorrow|wait|defer|provided that|as soon as|next week)\b/i;

function exactBody(body: string, input: Message): boolean {
  const digest = hash(body);
  return [input.text, input.lastAssistantText ?? ""].some((text) => {
    const introduction = /^(?:[^\r\n]*\b(?:draft|comment|message|review|email)\b[^\r\n]*:)\s*\r?\n/i.exec(text.trim());
    const draft = introduction ? text.trim().slice(introduction[0].length) : text.trim();
    if (hash(draft) === digest) return true;
    const fenced = /^```[^\r\n]*\r?\n([\s\S]+?)\r?\n```$/.exec(draft);
    if (fenced && hash(fenced[1]) === digest) return true;
    return draft.split(/\r?\n/).every((line) => line.startsWith(">")) && hash(draft.replace(/^> ?/gm, "")) === digest;
  });
}

function prRefs(text: string, qualifiedOnly = false): string[] {
  return [...text.matchAll(/https:\/\/([\w.-]+)\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b|\b([\w.-]+\/[\w.-]+)#(\d+)\b|\b(?:PR|pull request)\s*#?(\d+)\b|(?<![\w/])#(\d+)\b/gi)]
    .filter((m) => !qualifiedOnly || m[1] || (m[4] && !/[\w./@-]/.test(text[m.index - 1] ?? "")))
    .map((m) => m[1] ? `${m[1]}/${m[2]}#${m[3]}` : m[4] ? `${m[4]}#${m[5]}` : m[6] ?? m[7]);
}

function matchesTarget(target: string, input: Message): boolean {
  const preceding = input.lastAssistantText ?? "";
  if (/^(?:\d+|[\w.-]+\/[\w.-]+#\d+|https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+\/pull\/\d+)$/i.test(target)) {
    const expected = prRefs(/^\d+$/.test(target) ? `PR ${target}` : target)[0].toLowerCase();
    const refs = prRefs(input.text);
    const number = /^[\w.-]+\/[\w.-]+#(\d+)$/.exec(expected)?.[1];
    if (number && refs.length && refs.every((ref) => ref === number)) {
      const shown = prRefs(preceding, true).filter((ref) => ref.endsWith(`#${number}`));
      return shown.length > 0 && shown.every((ref) => {
        const target = ref.toLowerCase();
        return target === expected || target === `github.com/${expected}`;
      });
    }
    const named = refs.length ? refs : prRefs(preceding);
    return named.length > 0 && named.every((ref) => ref.toLowerCase() === expected);
  }
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!/^[\w~$@#./{}:-]+$/.test(target)) return false;
  return new RegExp(`(?<![\\w./@#-])${escaped}(?![\\w./@#-])`).test(input.text);
}

function flagsMatch(args: readonly string[], allowed: readonly string[]): boolean {
  let positional = 0;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].split("=")[0];
    if (allowed.includes(flag)) {
      if (!args[i].includes("=") && (!args[++i] || args[i].startsWith("-"))) return false;
    } else if (args[i].startsWith("-") || ++positional > 1) return false;
  }
  return positional === 1;
}

function reviewersIn(args: readonly string[]): string[] {
  const reviewers: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--add-reviewer") reviewers.push(...args[++i].split(","));
    else if (arg.startsWith("--add-reviewer=")) reviewers.push(...arg.slice("--add-reviewer=".length).split(","));
    else if (["-R", "--repo"].includes(arg)) i++;
  }
  return reviewers;
}

const mergeFlags = new Set(["--squash", "--merge", "--rebase", "--delete-branch"]);
function mergeFor(match: HeldMatch, text: string): boolean {
  if (!match.shell) return false;
  const [binary, group, verb, ...args] = match.shell.argv;
  if (basename(binary) === "git") return text.includes(`\`${match.shell.source.trim()}\``);
  return basename(binary) === "gh" && group === "pr" && verb === "merge"
    && flagsMatch(args.filter((arg) => !mergeFlags.has(arg)), ["-R", "--repo"]);
}

function namesReviewer(text: string, login: string): boolean {
  const name = login.replace(/^@/, "").toLowerCase();
  const quoted = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`(?<![\\w./@-])@${quoted}(?![\\w./@-])`, "i").test(text)) return true;
  const named = /\b(?:from|with)\s+([\s\S]+)/i.exec(text)?.[1];
  return named !== undefined && matchesTarget(name, { text: named.toLowerCase().replace(/@(?=[\w-])/g, ""), lastAssistantText: null });
}

function sendFor(match: HeldMatch): Send | undefined {
  if (match.shell) {
    const [binary, group, action, ...tail] = match.shell.argv;
    const program = basename(binary);
    if (program === "gh" && group === "pr") {
      const repoFlags = ["-R", "--repo"];
      if (action === "edit" && flagsMatch(tail, [...repoFlags, "--add-reviewer"])) {
        const reviewers = reviewersIn(tail);
        if (reviewers.length && reviewers.every((login) => /^@?[\w-]+(?:\/[\w-]+)?$/.test(login))) return { name: "review-request", reviewers };
      }
      if (action === "ready" && flagsMatch(tail, repoFlags)) return { name: "ready" };
      if (action === "comment" && flagsMatch(tail, [...repoFlags, "-b", "--body"])) {
        const body = option(tail, "-b", "--body");
        return body?.trim() ? { name: "comment", body } : undefined;
      }
      if (action === "review") {
        const modes = tail.filter((arg) => ["--comment", "--approve", "--request-changes"].includes(arg));
        const rest = tail.filter((arg) => !modes.includes(arg));
        const body = option(rest, "-b", "--body");
        if (modes.length === 1 && modes[0] === "--comment" && body?.trim() && flagsMatch(rest, [...repoFlags, "-b", "--body"])) {
          return { name: "review", body };
        }
      }
    }
    if (["slack-send", "mail-send"].includes(program)) {
      const args = match.shell.argv.slice(1);
      const fields = ["--channel", "--recipient", "--to", "--text", "--body", "--message"];
      const body = option(args, "--text", "--body", "--message");
      if (body?.trim() && positionals(args, fields).length === 0 && flagsMatch([...args, "_"], fields)) return { name: "message", body };
    }
    return;
  }
  if (match.act.type === "tool") {
    const args: ToolInput = sendToolArgs(match.act.toolName, match.act.input).args;
    const targets = ["channel", "channel_id", "to", "recipient", "target"];
    if (targets.filter((key) => typeof args[key] === "string" && args[key] === match.target).length !== 1) return;
    if (Object.keys(args).some((key) => ![...targets, "text", "body", "message"].includes(key))) return;
    const bodies = [args.text, args.body, args.message].filter((part) => typeof part === "string");
    if (bodies.length === 1 && bodies[0].trim()) return { name: "message", body: bodies[0] };
  }
}

const intents: Record<Send["name"] | "merge" | "credential", RegExp> = {
  comment: /^(?:post|send|leave|add|publish)\b[^.?!\n]*\bcomment\b|^comment\s+on\b/i,
  "review-request": /^(?:re[- ]?request|request)\s+(?:a\s+)?review\b/i,
  review: /^(?:post|send|submit)\b[^.?!\n]*\breview\b/i,
  ready: /^mark\b[^.?!\n]*\bready\b/i,
  message: /^(?:send|post|publish)\b/i,
  merge: /^(?:merge|push)\b/i,
  credential: /^(?:read|retrieve|show|fetch)\b/i,
};

function instructions(text: string): string[] {
  const first = text.trim().split(/\r?\n\s*\r?\n/, 1)[0].replace(/^(?:please\s+|yes[, :]+\s*)/i, "");
  if (negative.test(first) || first.includes("?")) return [];
  return first.split(/\s+and\s+(?=(?:re[- ]?request|request|mark|merge|push|send|post|read)\b)/i);
}

export function mightBindConsent(text: string): boolean {
  return instructions(text).some((part) => Object.values(intents).some((intent) => intent.test(part)));
}

export function boundConsent(match: HeldMatch, input: Message): string | undefined {
  if (match.kind === "production" || match.effects.length !== 1) return;
  if (match.shell) {
    const source = match.shell.source.trim();
    if (!literalShell(match.kind === "credential" ? source.replaceAll("~", "x") : source)
      || match.shell.cwd !== match.shell.invocationCwd) return;
  }
  if (!matchesTarget(match.target, input)) return;

  if (match.kind === "merge" && !mergeFor(match, input.text)) return;
  const send = match.kind === "send" ? sendFor(match) : undefined;
  if (match.kind === "send" && !send) return;
  const name = send?.name ?? match.kind as "merge" | "credential";
  if (send?.body === undefined && negative.test(input.text)) return;
  if (!instructions(input.text).some((part) => intents[name].test(part)
    && (send?.reviewers ?? []).every((login) => namesReviewer(part, login)))) return;
  if (send?.body !== undefined && !exactBody(send.body, input)) return;
  return JSON.stringify([name, match.target.toLowerCase()]);
}
