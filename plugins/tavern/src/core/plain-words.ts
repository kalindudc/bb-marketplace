import { cleanRavenText } from "./raven.ts";

const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const reference = new RegExp(
  "(?<![\\w@])(?:@?thread:)?(qst_[\\w-]+|thr_[\\w-]+|" + uuid + ")(?:[ \\t]+(?:v[0-9]+|version[ \\t]+[0-9]+)\\b)?", "gi",
);
const form = /::[a-z][\w-]*\{(?:[^"}]|"(?:\\.|[^"\\])*")*\}|^[ \t]*(?:>[ \t]*)?raven@tavern\b[^\n]*/gim;
const fenced = /^[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*(?:`{3,}|~{3,})[^\n]*$|(?![\s\S]))/gm;

function withoutJson(text: string) {
  const start = /\{(?=\s*")|\[(?=\s*["[{\d-]|\s*(?:true|false|null)\b)/g;
  let cursor = 0, result = "";
  for (let found = start.exec(text); found; found = start.exec(text)) {
    const at = found.index;
    let depth = 0, quoted = false, end = at;
    for (; end < text.length; end++) {
      const c = text[end];
      if (quoted && c === "\\") { end++; continue; }
      if (c === '"') quoted = !quoted;
      if (quoted) continue;
      if (c === "{" || c === "[") depth++;
      if ((c === "}" || c === "]") && --depth === 0) break;
    }
    try {
      JSON.parse(text.slice(at, end + 1));
    } catch {
      continue;
    }
    result += text.slice(cursor, at).trimEnd();
    cursor = start.lastIndex = end + 1;
  }
  return result + text.slice(cursor);
}

const assignment = /(?:^|[ \t])(?:[\w.-]+|"[^"\n]+")=\S+/g;
const machineLine = /^\s*\d+=\S+|\b[\da-f]{7,40},\d+,[\w:-]+,[\w-]+(?:,[\w-]+)*|(?:\d+|[#\w.-]+)\|\S+\|\S+/i;
const quotedField = /\b(?:id|state|status|version|threadId|questId|askId|ravenId)\s*:\s*"(?:\\.|[^"\n])*"[,;]?/gi;

export function looksLikeWorkingState(text: string) {
  return text.split(/\r?\n/).some(line => machineLine.test(line) || [...line.matchAll(assignment)].length > 1 ||
    /^\s*[\w.-]+=\S+\s*$/i.test(line));
}

const prose = (text: string) => withoutJson(cleanRavenText(text).replace(fenced, "").replace(form, ""))
  .replace(/!?\[([^\]\n]+)\]\([^\n)]*\)/g, "$1")
  .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
  .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, (_match, stars, underscores) => stars ?? underscores)
  .replace(/`([^`\n]+)`/g, "$1")
  .replace(quotedField, "")
  .split("\n").filter(line => !looksLikeWorkingState(line)).join("\n");

const generic = (id: string) => /^qst_/i.test(id) ? "a quest" : /^thr_/i.test(id) ? "a thread" : "a reference";

export function plainWords(text: string, label: (id: string) => string | undefined = () => undefined,
  fallback: (id: string) => string = generic): string {
  return prose(text).replace(reference, (_raw, id: string) => {
    const resolved = label(id.toLowerCase());
    return (resolved && prose(resolved).replace(reference, (_ref, nested: string) => generic(nested)).trim()) || fallback(id);
  }).replace(/([!?])\.(?=\s|$)/g, "$1").replace(/[ \t]+([.,;:!?])/g, "$1").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}
