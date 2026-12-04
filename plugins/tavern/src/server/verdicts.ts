import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { modelFamily } from "../core/jobs.ts";
import { guardHost } from "../host/guard-contract.ts";
import type { Database } from "../store/db.ts";
import type { JournalStore } from "../store/journal.ts";
import { readPlan, writePlan } from "../store/plans.ts";
import { independence, insertVerdict, type VerdictInput } from "../store/verdicts.ts";
import { resolveThreadIdentity } from "./identity.ts";

export function createVerdicts(bb: BbPluginApi, db: Database, journal: JournalStore) {
  async function verify(checker: ThreadId, questId: QuestId, verdict: VerdictInput, signal: AbortSignal) {
    if (checker === verdict.maker) throw new Error("A Warden cannot give a verdict on its own work.");
    const maker = resolveThreadIdentity(db, verdict.maker);
    if (!maker || maker.questId !== questId || maker.job === "descendant") {
      throw new Error("Name the maker's worker or Keeper thread in this quest.");
    }
    const thread = await bb.sdk.threads.get({ threadId: checker, signal });
    if (!thread.environmentId) throw new Error("The Warden has no checkout to verify.");
    const env = await bb.sdk.environments.get({ environmentId: thread.environmentId });
    if (!env.path || !env.isGitRepo || env.projectId !== thread.projectId) {
      throw new Error("The Warden has no Git checkout to verify.");
    }
    const [checking, madeBy] = await Promise.all([
      bb.sdk.threads.defaultExecutionOptions({ threadId: checker, signal }),
      bb.sdk.threads.defaultExecutionOptions({ threadId: verdict.maker, signal }),
    ]);
    const check = await bb.hosts.experimental_client({ contract: guardHost }).call("checkCheckout",
      { path: env.path, commit: verdict.commit }, { hostId: env.hostId, signal });
    if (check === "moved") throw new Error("The Warden's HEAD is not the named commit.");
    if (check === "dirty") throw new Error("The Warden's checkout is not clean.");
    const checkerFamily = modelFamily(checking?.model);
    const makerFamily = modelFamily(madeBy?.model);
    return { ...verdict, id: randomUUID(), questId, checker, checkerFamily, makerFamily };
  }

  function record(verdict: Awaited<ReturnType<typeof verify>>, evidence: string) {
    const { questId, maker, entry, deliverable, result, checkerFamily, makerFamily } = verdict;
    const plan = deliverable ? readPlan(db, questId) : undefined;
    if (deliverable && !plan?.deliverables.some(({ id }) => id === deliverable)) {
      throw new Error("The named deliverable does not exist in this quest.");
    }
    if (entry) journal.change(maker, { action: "verdict", id: entry, status: result }, questId);
    if (plan && result === "verified" && plan.deliverables.some(({ id, state }) => id === deliverable && state !== "seen")) {
      writePlan(db, questId, { ...plan, changeCount: plan.changeCount + 1,
        deliverables: plan.deliverables.map((item) => item.id === deliverable ? { ...item, state: "seen" } : item) });
    }
    insertVerdict(db, { ...verdict, evidence });
    return { ...verdict, independence: independence(checkerFamily, makerFamily) };
  }

  return { verify, record };
}

export type Verdicts = ReturnType<typeof createVerdicts>;
