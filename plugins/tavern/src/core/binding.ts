import { createHash } from "node:crypto";
import { basename } from "node:path";
import { forgeAdapters, matchesForgeReference, type ForgeShape } from "./forges.ts";
import { type HeldMatch } from "./held-acts.ts";
import type { GuardPolicy } from "./matcher.ts";
import { sendCommandBody, sendToolBody } from "./send-tools.ts";

type Message = { text: string; lastAssistantText: string | null };
type Send = ForgeShape | { name: "message"; body: string; reviewers?: never };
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

function matchesTarget(target: string, input: Message): boolean {
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!/^[\w~$@#./{}:-]+$/.test(target)) return false;
  return new RegExp(`(?<![\\w./@#-])${escaped}(?![\\w./@#-])`).test(input.text);
}

function namesReviewer(text: string, login: string): boolean {
  const name = login.replace(/^@/, "").toLowerCase();
  const quoted = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`(?<![\\w./@-])@${quoted}(?![\\w./@-])`, "i").test(text)) return true;
  const named = /\b(?:from|with)\s+([\s\S]+)/i.exec(text)?.[1];
  return named !== undefined && matchesTarget(name, { text: named.toLowerCase().replace(/@(?=[\w-])/g, ""), lastAssistantText: null });
}

function sendFor(match: HeldMatch, policy?: GuardPolicy): Send | undefined {
  const body = match.shell
    ? sendCommandBody(basename(match.shell.argv[0]), match.shell.argv.slice(1), policy?.sendCommands ?? [], match.target)
    : match.act.type === "tool" ? sendToolBody(match.act.toolName, match.act.input, policy?.sendTools ?? [], match.target) : undefined;
  if (body) return { name: "message", body };
}

const intents: Record<Send["name"] | "merge" | "credential", RegExp> = {
  comment: /^(?:post|send|leave|add|publish)\b[^.?!\n]*\bcomment\b|^comment\s+on\b|^post\s+this\s+on\b/i,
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

export function boundConsent(match: HeldMatch, input: Message, policy?: GuardPolicy): string | undefined {
  if (match.kind === "production" || match.effects.length !== 1) return;
  if (match.shell) {
    const source = match.shell.source.trim();
    if (!literalShell(match.kind === "credential" ? source.replaceAll("~", "x") : source)
      || match.shell.cwd !== match.shell.invocationCwd) return;
    if (match.kind !== "credential" && source.split(/[ \t]/, 1)[0] !== match.shell.argv[0]) return;
  }
  const [program, ...args] = match.shell?.argv ?? [];
  const adapter = program ? forgeAdapters(policy?.profiles).find(forge => forge.program === basename(program)) : undefined;
  let send: Send | undefined;
  if (adapter && match.kind !== "credential") {
    if (adapter.invalid || !adapter.enabled || adapter.classify(args)?.target !== match.target ||
      !matchesForgeReference(match.target, input.text, input.lastAssistantText ?? "", adapter.refs, adapter.id === "github")) return;
    send = adapter.consentShape(args);
    if (!send || (send.name === "merge") !== (match.kind === "merge")) return;
  } else {
    if (!matchesTarget(match.target, input)) return;
    if (match.kind === "merge" && (program === undefined || basename(program) !== "git"
      || !input.text.includes(`\`${match.shell!.source.trim()}\``))) return;
    if (match.kind === "send") {
      send = sendFor(match, policy);
      if (!send) return;
    }
  }
  const name = send?.name ?? match.kind as "merge" | "credential";
  if (send?.body === undefined && negative.test(input.text)) return;
  if (!instructions(input.text).some((part) => intents[name].test(part)
    && (send?.reviewers ?? []).every((login) => namesReviewer(part, login)))) return;
  if (send?.body !== undefined && !exactBody(send.body, input)) return;
  return JSON.stringify([name, match.target.toLowerCase()]);
}
