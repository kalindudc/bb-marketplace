import { createHash } from "node:crypto";
import { z } from "zod";
import { cleanRavenText } from "./raven.ts";
import { withinBytes } from "./text.ts";

export const forgeOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const sha = z.string().regex(forgeOid).transform(s => s.toLowerCase());
const https = z.url({ protocol: /^https$/ }).refine(s => {
  const url = new URL(s);
  return !url.username && !url.password;
});
const date = z.iso.datetime({ offset: true });
const id = z.string().min(1).refine(s => cleanRavenText(s) === s && !/[\r\n\t]/.test(s));
const fields = {
  v: z.literal(1), change: https, id, at: date, actor: z.string(), text: z.string().optional(),
  url: https.optional(), head: sha.optional(), check: z.string().optional(), thread: id.optional(), comment: id.optional(),
};
const event = <K extends string, S extends readonly [string, ...string[]]>(kind: K, states: S) =>
  z.object({ ...fields, kind: z.literal(kind), state: z.enum(states) });
export const reviewDecisions = z.enum(["approved", "changes-requested", "review-required"]);
export const forgeEvent = z.discriminatedUnion("kind", [
  event("review", ["approved", "changes-requested", "commented"]),
  z.object({ ...fields, kind: z.literal("comment"), state: z.undefined().optional() }),
  event("thread", ["opened", "resolved", "reopened"]).extend({ thread: id }),
  event("check", ["pending", "success", "failure", "cancelled", "all-green", "first-failure"]).extend({ check: z.string().min(1) }),
  event("merge-state", ["mergeable", "conflicting", "unknown"]).extend({ decision: reviewDecisions.optional() }),
  event("state", ["draft", "open", "closed", "merged"]).extend({ mergeCommit: sha.optional() }),
  event("queue", ["queued", "merging", "removed", "failed"]),
]).refine(row => row.kind !== "state" || row.state !== "merged" || row.mergeCommit !== undefined,
  "A merged change must name its merge commit.");
export const forgeDeploy = z.object({
  v: z.literal(1), id, environment: z.string().min(1), at: date, sha, change: https.optional(), url: https.optional(),
  state: z.enum(["pending", "in-progress", "success", "failure", "error", "inactive"]),
  sourceId: z.int().optional(),
});
export type ForgeEvent = z.output<typeof forgeEvent>;
export type ForgeDeploy = z.output<typeof forgeDeploy>;
export type ForgePage<T> = { events: T[]; cursor: string; viewer?: string };
export type WatchedChange = { url: string; head?: string };
export type WatchedCommit = { repository: string; sha: string; change?: string };
export type FindChange = { cwd: string; repository: string; head: string };

const clean = (s: string, bytes: number) => withinBytes(cleanRavenText(s), bytes);
export function normalizeEvent(row: unknown, bytes: number): ForgeEvent | undefined {
  const event = forgeEvent.safeParse(row);
  if (!event.success) return;
  const { actor, text, check } = event.data;
  return { ...event.data, actor: clean(actor, bytes), ...(text === undefined ? {} : { text: clean(text, bytes) }),
    ...(check === undefined ? {} : { check: clean(check, bytes) }) };
}
export function normalizeDeploy(row: unknown, bytes: number): ForgeDeploy | undefined {
  const deploy = forgeDeploy.safeParse(row);
  if (deploy.success) return { ...deploy.data, environment: clean(deploy.data.environment, bytes) };
}

const cursor = z.string().refine(s => !s.includes("\0") && Buffer.byteLength(s) <= 4096);
export const forgeCursor = (value = "") => cursor.parse(value);
export function forgeJson(output?: string): unknown {
  try { return output === undefined ? undefined : JSON.parse(output); }
  catch { return undefined; }
}
export function parseForgePage<T>(output: string, accept: (row: unknown) => T | undefined): ForgePage<T> {
  const rows = output.trim().split(/\r?\n/).map(forgeJson);
  const footer = z.strictObject({ v: z.literal(1), cursor, viewer: id.optional() }).safeParse(rows.pop());
  if (!footer.success || rows.some(row => row && typeof row === "object" && "cursor" in row && !("kind" in row) && !("environment" in row))) {
    throw new Error("Forge output must end with one v1 cursor line.");
  }
  return { events: rows.flatMap(row => accept(row) ?? []), cursor: footer.data.cursor,
    ...(footer.data.viewer && { viewer: footer.data.viewer }) };
}

export const forgeDigest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const snapshot = <T>(events: T[]): ForgePage<T> => ({ events, cursor: forgeDigest(events) });
export const forgeTime = (...values: unknown[]) => values.find(value => date.safeParse(value).success) as string | undefined
  ?? "1970-01-01T00:00:00Z";

export function forgeRepository(value: string, defaultHost: string) {
  const url = new URL(value.startsWith("https://") ? value : `https://${defaultHost}/${value}`);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    !/^\/(?:[\w.-]+\/)+[\w.-]+$/.test(url.pathname) || url.pathname.split("/").some(part => part.startsWith("-"))) {
    throw new Error("Use a qualified HTTPS repository URL or a namespace/repository path.");
  }
  return { host: url.host, path: url.pathname.slice(1), url: url.href };
}

export function forgeChange(url: string, path: string) {
  const parsed = new URL(url);
  const [repository, selector, extra] = parsed.pathname.split(path);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash ||
    extra !== undefined || !/^[1-9]\d*$/.test(selector ?? "")) throw new Error("Use a qualified HTTPS change URL for this forge.");
  return { ...forgeRepository(parsed.origin + repository, parsed.host), selector, change: parsed.href };
}

export function checkState(status: string, conclusion?: string): "pending" | "success" | "failure" | "cancelled" {
  const state = (conclusion || status || "").toLowerCase();
  if (["success", "neutral", "skipped"].includes(state)) return "success";
  if (["cancelled", "canceled"].includes(state)) return "cancelled";
  if (["failure", "failed", "error", "timed_out", "action_required", "startup_failure", "stale"].includes(state)) return "failure";
  return "pending";
}
export function deployState(value: string): ForgeDeploy["state"] | undefined {
  const state = value?.toLowerCase();
  if (["running", "in_progress"].includes(state)) return "in-progress";
  if (["created", "queued", "blocked", "pending"].includes(state)) return "pending";
  if (["failed", "failure"].includes(state)) return "failure";
  if (["canceled", "cancelled", "inactive", "skipped"].includes(state)) return "inactive";
  if (state === "error" || state === "success") return state;
}

export function checkRollup(change: string, head: string, checks: readonly ForgeEvent[]) {
  const failed = checks.filter(check => check.state === "failure").sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))[0];
  const green = checks.length > 0 && checks.every(check => check.state === "success");
  if (!green && !failed) return;
  const state = failed ? "first-failure" : "all-green";
  return { v: 1, change, head, id: forgeDigest("rollup", head, state), kind: "check", state, actor: "",
    check: failed?.check ?? "All checks", at: failed?.at ?? checks.map(check => check.at).sort().at(-1) };
}
