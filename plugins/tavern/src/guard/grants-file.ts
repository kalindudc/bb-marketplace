import { randomUUID } from "node:crypto";
import { appendFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
}

type GuardRecord = {
  threadId: string;
  at: number;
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

export function issueGrant(dir: string, grant: Grant): string {
  if (!digestPattern.test(grant.digest) || !Number.isSafeInteger(grant.expiresAt)) throw new Error("Invalid Tavern grant");
  const id = randomUUID();
  const pending = join(dir, "pending", grant.digest);
  mkdirSync(pending, { recursive: true, mode: 0o700 });
  atomicWrite(join(pending, `${id}.json`), JSON.stringify(grant));
  return id;
}

export function claimGrant(dir: string, threadId: string, digest: string): string | undefined {
  if (!digestPattern.test(digest)) throw new Error("Invalid Tavern act digest");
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
      const used = join(dir, "used");
      mkdirSync(used, { recursive: true, mode: 0o700 });
      // Pending files are immutable and never reused; only one caller can move this file.
      renameSync(path, join(used, file));
      if (grant.expiresAt > Date.now()) return file.slice(0, -5);
    } catch (error) {
      if (!absent(error)) throw error;
    }
  }
}

export function recordGuardCall(dir: string, record: GuardRecord): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  appendFileSync(join(dir, "calls.jsonl"), JSON.stringify(record) + "\n", { mode: 0o600 });
}

export function readGuardRecords(dir: string): GuardRecord[] {
  try {
    return readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (absent(error)) return [];
    throw error;
  }
}
