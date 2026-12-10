import { z } from "zod";
import { WORKER_JOBS } from "./jobs.ts";
import { statusView } from "./status.ts";

const text = z.string();
const at = z.number();
export const workerReportView = z.object({ id: text, author: text.nullable(), at, status: z.enum(["done", "blocked", "question"]),
  summary: text, evidence: text.nullable(), verdict: z.enum(["verified", "rejected"]).nullable() });
export const workerCheckView = z.object({ id: text, at: at.nullable(), commit: text, result: z.enum(["verified", "rejected"]),
  work: text.nullable(), supersededCommit: text.nullable() });
export const workerChainView = z.array(z.object({ id: text, before: text, after: text.nullable(),
  first: z.enum(["verified", "rejected"]), last: z.enum(["verified", "rejected"]).nullable(), requests: z.array(text) }));
export const endReasons = ["reported", "unreported", "superseded", "quest-closed", "replaced"] as const;
export const workerRecordView = z.object({ name: text, job: z.enum(WORKER_JOBS), state: text, model: text.nullable(), brief: text.nullable(),
  hiredAt: at.nullable(), hiredBy: text.nullable(), keepReason: text.nullable(), endedReason: z.enum(endReasons).nullable(), releaseNote: text.nullable(),
  costAtEnd: at.nullable(), currentCost: at.nullable().optional(), handoffs: z.array(workerReportView), reports: z.array(workerReportView), updates: z.array(statusView),
  messages: z.array(z.object({ id: z.number(), at, author: text.nullable(), text, recheck: z.boolean() })),
  commits: z.array(z.object({ id: z.number(), at, sha: text })), checks: z.array(workerCheckView),
});
export type WorkerRecord = z.output<typeof workerRecordView>;
export type WorkerReport = z.output<typeof workerReportView>;
export type WorkerChain = z.output<typeof workerChainView>;
