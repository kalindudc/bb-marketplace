import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MatchResult } from "../core/matcher.ts";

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
}

export type GuardRecord = {
  threadId: string;
  at: number;
  recordId?: string;
  match: Exclude<MatchResult, { kind: "none" }>;
} & ({ decision: "held" | "recorded" | "refused"; grantId?: never } | { decision: "granted"; grantId: string });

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

export function claimGrant(dir: string, threadId: string, digest: string): string | undefined {
  if (!digestPattern.test(digest)) throw new Error("Invalid Tavern act digest");
  if (guardFenced(dir)) return;
  const pending = join(dir, "pending", digest);
  let files: string[];
  try { files = readdirSync(pending); } catch (error) { if (absent(error)) return; throw error; }
  for (const file of files.filter((name) => idPattern.test(name))) {
    const path = join(pending, file);
    try {
      if (!lstatSync(path).isFile()) continue;
      const grant: Grant | null = JSON.parse(readFileSync(path, "utf8"));
      if (grant?.threadId !== threadId || grant.digest !== digest
        || !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= Date.now()) continue;
      const issuer = grant.issuerThreadId ? join(dir, "..", grant.issuerThreadId) : undefined;
      if (issuer && guardFenced(issuer)) continue;
      const used = join(dir, "used");
      mkdirSync(used, { recursive: true, mode: 0o700 });
      // Pending files are immutable and never reused; only one caller can move this file.
      renameSync(path, join(used, file));
      if (!(issuer && guardFenced(issuer)) && !guardFenced(dir) && grant.expiresAt > Date.now()) return file.slice(0, -5);
    } catch (error) {
      if (!absent(error)) throw error;
    }
  }
}

export function recordGuardCall(dir: string, record: GuardRecord): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const value = JSON.stringify(record);
  appendFileSync(join(dir, "calls.jsonl"), value + "\n", { mode: 0o600 });
  if (record.decision === "held" && record.match.kind === "production" && record.recordId) {
    const queue = join(dirname(dir), "production-holds");
    mkdirSync(queue, { recursive: true, mode: 0o700 });
    atomicWrite(join(queue, `${record.recordId}.json`), value);
  }
}

export function drainProductionHolds(dataDir: string, record: (entry: GuardRecord) => void): void {
  const queue = join(dataDir, "guard", "production-holds");
  let files: string[];
  try { files = readdirSync(queue); } catch (error) { if (absent(error)) return; throw error; }
  for (const file of files.filter((name) => idPattern.test(name))) {
    const path = join(queue, file);
    record(JSON.parse(readFileSync(path, "utf8")));
    rmSync(path);
  }
}

export function readGuardRecords(dir: string): GuardRecord[] {
  try {
    return readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (absent(error)) return [];
    throw error;
  }
}
