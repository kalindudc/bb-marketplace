import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MatchResult } from "../core/matcher.ts";
import { guardLimits } from "./limits.ts";

const digestPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-f0-9-]{36}\.json$/;
export const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export function grantDirectory(dataDir: string, threadId: string): string {
  if (!/^thr_[a-zA-Z0-9_-]+$/.test(threadId)) throw new Error("Invalid Tavern guard thread id");
  return join(dataDir, "guard", threadId);
}

interface Grant {
  threadId: string;
  digest: string;
  expiresAt: number;
  issuerThreadId?: string;
  invocation?: string;
}

export type GuardRecord = {
  threadId: string;
  at: number;
  recordId?: string;
  draftUrl?: string;
  match: Exclude<MatchResult, { kind: "none" }>;
} & ({ decision: "held" | "recorded" | "refused"; grantId?: never } | { decision: "granted"; grantId: string } | { decision: "refused-at-use"; grantId: string; reason: string });

export function atomicWrite(file: string, value: string) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, value, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function grantUsed(dir: string, id: string): boolean {
  return existsSync(join(dir, "used", `${id}.json`));
}

export function grantRefusal(dir: string, id: string): { at: number; reason: string } | undefined {
  if (!idPattern.test(`${id}.json`)) throw new Error("Invalid Tavern grant");
  try { return JSON.parse(readFileSync(join(dir, "refused", `${id}.json`), "utf8")); }
  catch (error) { if (!absent(error)) throw error; }
}

export function guardFenced(dir: string): boolean {
  return existsSync(join(dir, "fenced"));
}

export function fenceGuard(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicWrite(join(dir, "fenced"), "");
}

export function issueGrant(dir: string, grant: Grant, id: string = randomUUID()): string {
  const file = `${id}.json`;
  if (!idPattern.test(file) || !digestPattern.test(grant.digest) || !Number.isSafeInteger(grant.expiresAt)) {
    throw new Error("Invalid Tavern grant");
  }
  const pending = join(dir, "pending", grant.digest);
  const path = join(pending, file);
  if (existsSync(path) || grantUsed(dir, id)) return id;
  mkdirSync(pending, { recursive: true, mode: 0o700 });
  atomicWrite(path, JSON.stringify(grant));
  return id;
}

export function discardPendingGrant(dir: string, digest: string, id: string): void {
  if (!digestPattern.test(digest) || !idPattern.test(`${id}.json`)) throw new Error("Invalid Tavern grant");
  rmSync(join(dir, "pending", digest, `${id}.json`), { force: true });
}

type PauseMarker = { all: boolean; quests: readonly string[] };
const pauseFile = (dataDir: string) => join(dataDir, "guard", "paused.json");

export function writePauseMarker(dataDir: string, marker: PauseMarker): void {
  const path = pauseFile(dataDir);
  if (!marker.all && !marker.quests.length) {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  atomicWrite(path, JSON.stringify(marker));
}

export function guardPaused(dataDir: string, questId?: string): boolean {
  try {
    const marker = JSON.parse(readFileSync(pauseFile(dataDir), "utf8")) as PauseMarker;
    return marker.all || (questId !== undefined && marker.quests.includes(questId));
  } catch (error) {
    return !absent(error);
  }
}

function entries(path: string): string[] {
  try { return readdirSync(path); } catch (error) { if (absent(error)) return []; throw error; }
}

export function claimGrant(dir: string, threadId: string, digest: string,
  invocation?: string, refuse?: (id: string, reason: string) => void): string | undefined {
  if (!digestPattern.test(digest)) throw new Error("Invalid Tavern act digest");
  const root = join(dir, "pending");
  function* digests() {
    yield digest;
    if (invocation) yield* entries(root).filter(name => name !== digest && digestPattern.test(name));
  }
  for (const candidate of digests()) {
    const pending = join(root, candidate);
    for (const file of entries(pending)) {
      if (!idPattern.test(file)) continue;
      const path = join(pending, file);
      try {
        if (!lstatSync(path).isFile()) continue;
        const grant: Grant | null = JSON.parse(readFileSync(path, "utf8"));
        if (grant?.threadId !== threadId || grant.digest !== candidate || !Number.isSafeInteger(grant.expiresAt)
          || (candidate !== digest && grant.invocation !== invocation)) continue;
        const id = file.slice(0, -5);
        const issuer = grant.issuerThreadId ? join(dir, "..", grant.issuerThreadId) : undefined;
        const denied = () => grantRefusal(dir, id)?.reason
          ?? (guardFenced(dir) || (issuer && guardFenced(issuer)) ? "The acting or approving thread was fenced."
            : grant.expiresAt <= Date.now() ? "The one-time approval expired."
            : candidate !== digest ? "The resolved act changed since approval." : undefined);
        const reason = denied();
        if (reason) {
          refuse?.(id, reason);
          return;
        }
        const used = join(dir, "used");
        mkdirSync(used, { recursive: true, mode: 0o700 });
        // Pending files are immutable and never reused; only one caller can move this file.
        renameSync(path, join(used, file));
        const afterClaim = denied();
        if (!afterClaim) return id;
        refuse?.(id, afterClaim);
        return;
      } catch (error) {
        if (!absent(error)) throw error;
      }
    }
  }
}

export function recordGuardCall(dir: string, record: GuardRecord, byteLimit = guardLimits.callReceiptBytes, setup = false): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (record.decision === "refused-at-use") {
    const file = `${record.grantId}.json`;
    if (!idPattern.test(file)) throw new Error("Invalid Tavern grant");
    const refused = join(dir, "refused");
    mkdirSync(refused, { recursive: true, mode: 0o700 });
    if (existsSync(join(refused, file))) return;
    atomicWrite(join(refused, file), JSON.stringify({ at: record.at, reason: record.reason }));
  }
  const value = JSON.stringify(record);
  const log = join(dir, "calls.jsonl");
  try {
    const size = statSync(log).size;
    if (size && size + Buffer.byteLength(value) + 1 > byteLimit) renameSync(log, `${log}.previous`);
  } catch (error) {
    if (!absent(error)) throw error;
  }
  appendFileSync(log, value + "\n", { mode: 0o600 });
  if (record.decision === "held" && (setup || record.match.kind === "production") && record.recordId) {
    const queue = join(dirname(dir), setup ? "setup-holds" : "production-holds");
    mkdirSync(queue, { recursive: true, mode: 0o700 });
    atomicWrite(join(queue, `${record.recordId}.json`), value);
  }
}

type ConsumeHold = (entry: GuardRecord) => void;
export const drainProductionHolds = (dir: string, record: ConsumeHold, warn: (message: string) => void) =>
  drainHolds(dir, "production", record, warn);
export const drainSetupHolds = (dir: string, record: ConsumeHold, warn: (message: string) => void) =>
  drainHolds(dir, "setup", record, warn);

function drainHolds(dataDir: string, kind: "production" | "setup", record: ConsumeHold, warn: (message: string) => void): void {
  const queue = join(dataDir, "guard", `${kind}-holds`);
  let files: string[];
  try { files = readdirSync(queue); } catch (error) { if (absent(error)) return; throw error; }
  for (const file of files.filter((name) => idPattern.test(name))) {
    const path = join(queue, file);
    try {
      let entry: GuardRecord;
      try {
        entry = JSON.parse(readFileSync(path, "utf8"));
        if (entry?.recordId !== file.slice(0, -5) || typeof entry.threadId !== "string"
            || entry.decision !== "held" || (kind === "production" && entry.match?.kind !== "production") || !digestPattern.test(entry.match?.act?.digest)) {
          throw new SyntaxError(`Invalid ${kind} receipt`);
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        renameSync(path, `${path}.invalid`);
        warn(`Tavern quarantined an invalid ${kind} receipt: ${file}`);
        continue;
      }
      record(entry);
      rmSync(path);
    } catch (error) {
      if (!absent(error)) warn(`Tavern could not process ${kind} receipt ${file} (${(error as Error)?.name ?? "error"})`);
    }
  }
}

export function readGuardRecords(dir: string): GuardRecord[] {
  return ["calls.jsonl.previous", "calls.jsonl"].flatMap((file) => {
    try {
      return readFileSync(join(dir, file), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    } catch (error) {
      if (absent(error)) return [];
      throw error;
    }
  });
}
