import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import type { QuestId, ThreadId } from "../core/ids.ts";
import { modelFamily } from "../core/jobs.ts";
import { guardHost } from "../host/guard-contract.ts";
import type { Database } from "../store/db.ts";
import type { JournalStore } from "../store/journal.ts";
import { readPlan, writePlan } from "../store/plans.ts";
import { independence, insertVerdict, verdictLineage, type VerdictInput } from "../store/verdicts.ts";
import { readWorker } from "../store/workers.ts";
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
    const host = bb.hosts.experimental_client({ contract: guardHost });
    const check = await host.call("checkCheckout",
      { path: env.path, commit: verdict.commit }, { hostId: env.hostId, signal });
    if (check.status === "moved") throw new Error("The Warden's HEAD is not the named commit.");
    if (check.status === "dirty") throw new Error("The Warden's checkout is not clean.");
    const { tree } = check;
    let history: "ancestor" | "not-ancestor" | "same-checkout" | "unreadable" = "unreadable";
    try {
      const source = await bb.sdk.threads.get({ threadId: verdict.maker, signal });
      if (source.environmentId === thread.environmentId) history = "same-checkout";
      else if (source.environmentId) {
        const checkout = await bb.sdk.environments.get({ environmentId: source.environmentId });
        if (checkout.path && checkout.isGitRepo && checkout.projectId === source.projectId) {
          history = await host.call("makerHistory", { path: checkout.path, commit: verdict.commit, tree,
            checkerPath: checkout.hostId === env.hostId ? env.path : undefined }, { hostId: checkout.hostId, signal });
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      bb.log.warn(`Could not confirm the maker's checkout for verdict: ${String(error)}`);
    }
    if (history === "same-checkout") throw new Error("The Warden and maker cannot use the same checkout.");
    signal.throwIfAborted();
    if (history === "not-ancestor") throw new Error("Neither the commit nor its tree is in the maker's history. Ask the maker to keep it on their branch.");
    if (history === "unreadable" && (readWorker(db, checker)?.placementRule || readWorker(db, verdict.maker)?.placementRule)) {
      throw new Error("Tavern could not read the maker's checkout on its host. Keep both placed workers available and try again.");
    }
    const [checking, madeBy] = await Promise.all([
      bb.sdk.threads.defaultExecutionOptions({ threadId: checker, signal }),
      // A deleted maker thread need not have execution options anymore.
      history === "ancestor" ? bb.sdk.threads.defaultExecutionOptions({ threadId: verdict.maker, signal }) : undefined,
    ]);
    const checkerFamily = modelFamily(checking?.model);
    const makerFamily = modelFamily(madeBy?.model);
    return { ...verdict, tree, id: randomUUID(), questId, checker, checkerFamily, makerFamily, makerConfirmed: history === "ancestor" };
  }

  function record(verdict: Awaited<ReturnType<typeof verify>>, at: number, recheckOf?: string) {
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
    const lineage = verdictLineage(db, questId, verdict, recheckOf);
    insertVerdict(db, { ...verdict, ...lineage, at, evidence: "" });
    return { ...verdict, ...lineage, at, independence: independence(checkerFamily, makerFamily, verdict.makerConfirmed) };
  }

  return { verify, record };
}

export type Verdicts = ReturnType<typeof createVerdicts>;
