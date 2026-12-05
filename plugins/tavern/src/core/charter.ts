import { z } from "zod";

export const probePath = z.string().regex(/^(?:\/|[A-Za-z]:[/\\])[^\r\n\0]+$/, "Use one absolute executable path.");
const lines = z.array(z.string().trim().min(1));
const webLink = z.url({ protocol: /^https?$/ });
export const charterInput = z.union([z.string(), z.strictObject({
  instructions: z.string(), paths: lines.default([]), links: z.array(webLink).default([]), projects: lines.default([]),
  probes: z.array(probePath).default([]),
})]);
export type Charter = Exclude<z.output<typeof charterInput>, string>;

export function parseCharter(input: unknown, bytes?: number): Charter {
  const value = charterInput.parse(input);
  const charter: Charter = typeof value === "string"
    ? { instructions: value.trim(), paths: [], links: [], projects: [], probes: [] }
    : { ...value, instructions: value.instructions.trim(), probes: [...new Set(value.probes)] };
  if (!charter.instructions) throw new Error("Write the standing instructions for the outpost.");
  if (bytes !== undefined && new TextEncoder().encode(JSON.stringify(charter)).length > bytes) {
    throw new Error(`The entire outpost charter must fit in ${bytes.toLocaleString("en-US")} UTF-8 bytes.`);
  }
  return charter;
}

export function parseCharterText(text: string, bytes?: number) {
  return parseCharter(text.trimStart().startsWith("{") ? JSON.parse(text) : text, bytes);
}

export const charterOwnership = z.strictObject({
  paths: lines.optional(), links: z.array(webLink).optional(), projects: lines.optional(), probes: z.array(probePath).optional(),
});

type Subject = { path?: string; link?: string; projectId?: string };

function pathMatches(pattern: string, path: string) {
  const strip = (value: string) => value.replace(/^\.\//, "");
  const tokens = strip(pattern).match(/\*\*\/|\*\*|./gsu) ?? [];
  const chars = [...strip(path)];
  if (!tokens.some(token => token.includes("*") || token === "?")) return strip(pattern) === strip(path);
  let previous = new Uint8Array(chars.length + 1);
  previous[0] = 1;
  for (const token of tokens) {
    const next = new Uint8Array(previous.length);
    if (token === "**/" || token === "**" || token === "*") next[0] = previous[0];
    let seen = previous[0];
    for (let i = 1; i < next.length; i++) {
      const char = chars[i - 1];
      if (token === "**/") next[i] = previous[i] || (char === "/" ? seen : 0);
      else if (token === "**" || token === "*") next[i] = previous[i] || (token === "**" || char !== "/" ? next[i - 1] : 0);
      else if (token === char || token === "?" && char !== "/") next[i] = previous[i - 1];
      seen ||= previous[i];
    }
    previous = next;
  }
  return previous[chars.length] === 1;
}

function linkMatches(pattern: string, link: string) {
  const base = URL.parse(pattern), candidate = URL.parse(link);
  if (!base || !candidate || base.origin !== candidate.origin) return false;
  const path = base.pathname.replace(/\/$/, "");
  return (candidate.pathname === path || candidate.pathname.startsWith(path + "/")) &&
    (!base.search || base.search === candidate.search) && (!base.hash || base.hash === candidate.hash);
}

export function matchingOutposts<Id extends string>(rows: readonly { questId: Id; charter: Charter }[], subject: Subject): Id[] {
  return rows.filter(({ charter }) =>
    (subject.path !== undefined && charter.paths.some(pattern => pathMatches(pattern, subject.path!))) ||
    (subject.link !== undefined && charter.links.some(link => linkMatches(link, subject.link!))) ||
    (subject.projectId !== undefined && charter.projects.includes(subject.projectId))).map(({ questId }) => questId);
}
