import { createHash } from "node:crypto";
import type { Ask, Plan } from "../../shared/schema";
import { isNoticeEffect, needsKeeperReview } from "../ask-effects";

export type RavenAskOffer = { askId: string; version: string; handle: number; sentAt: number };
export type RavenAskOffers = { source: string; nextHandle: number; entries: RavenAskOffer[] };

export function ravenAskVersion(ask: Ask) {
  const { id, keeperThreadId, boardQuestId, question, why, kind, options, proceedAt, effect, target, draft, change, undo, runThreadId, scopeChange, releaseHoldId, lane } = ask;
  return createHash("sha256").update(JSON.stringify({ id, keeperThreadId, boardQuestId, question, why, kind, options,
    proceedAt, effect, target, draft, change, undo, runThreadId, scopeChange, releaseHoldId, lane })).digest("hex");
}

export function canOfferRavenAsk(ask: Ask) {
  return ask.state === "open" && ask.lane !== "keeper" && ask.lane !== "tavern" && !!ask.effect && !isNoticeEffect(ask.effect) && !needsKeeperReview(ask.effect);
}

export function assertRavenAskCurrent(ask: Ask, version: string, at: number, now: number) {
  if (!canOfferRavenAsk(ask) || ravenAskVersion(ask) !== version) throw new Error("That ask has closed or changed. Use a fresh reply or open the Tavern card.");
  if (at < ask.createdAt || ask.proceedAt !== null && (now >= ask.proceedAt || at >= ask.proceedAt))
    throw new Error("That ask’s answer window has closed. Open the Tavern card.");
}

// Extra words are safe only from this list; anything else may qualify or reverse the choice.
const choiceFiller = /^(?:(?:please|thanks|thank you|ok|okay|yes|yep|sure|looks good|lgtm|go ahead|sounds good|approved|ship it)(?: |$))*$/u;
const normalizeChoice = (text: string) => text.normalize("NFKC").toLowerCase().trim();
const optionWords = (text: string) => normalizeChoice(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

export function ravenOptions(ask: Ask, line: string) {
  const normalized = normalizeChoice(line), words = optionWords(normalized);
  const matches = (text: string) => {
    if (normalizeChoice(text) === normalized) return !!normalized;
    if (/[?]|[^\p{L}\p{M}\p{N}\p{P}\s]/u.test(normalized)) return false;
    const part = optionWords(text);
    return part.length > 0 && words.some((_, i) => part.every((word, j) => word === words[i + j]) &&
      choiceFiller.test(words.slice(0, i).join(" ")) && choiceFiller.test(words.slice(i + part.length).join(" ")));
  };
  const outcomes = ask.effect?.type === "decision" ? ask.effect.outcomes : undefined;
  return ask.options.filter(o => {
    const outcome = outcomes?.find(a => a.optionId === o.id)?.outcome;
    return matches(o.id) || matches(o.label) ||
      (o.id === "approve" || outcome === "approve") && ["approve", "approved", "approving", "yes", "ok"].some(matches) ||
      (o.id === "deny" || outcome === "decline") && ["decline", "declined", "declining", "deny", "no"].some(matches);
  });
}

export const ravenAskLabel = (kind: Ask["kind"]) => kind[0]!.toUpperCase() + kind.slice(1).replaceAll("-", " ");
const ravenAskDetails = (ask: Ask) => ({ why: ask.why, target: ask.target, commandThread: ask.runThreadId, change: ask.change, undo: ask.undo,
  draft: ask.draft ?? undefined, scopeChange: ask.scopeChange });

export function ravenCardContent(ask: Ask, readPlan: (questId: string, version: number) => Plan | null, clean: (text: string) => string) {
  const effect = ask.effect;
  const plan = effect?.type === "lead-plan" ? readPlan(effect.request.childQuestId, effect.request.version) :
    effect?.type === "greenlight" && ask.boardQuestId ? readPlan(ask.boardQuestId, effect.planVersion) : null;
  const details: { label: string; text: string; format?: "code" | "link" }[] = [];
  const add = (label: string, text?: string | null, format?: "code" | "link") => {
    if (text) details.push({ label: clean(label), text: clean(text), ...(format && { format }) });
  };
  const communication = effect?.type === "communication-hold" ? effect.hold : null;
  const shell = effect?.type === "grant-shell-act" ? effect.target :
    communication?.sendApproval && typeof communication.sendApproval === "object" ? communication.sendApproval.shell : null;
  add("Runs in", ask.runThreadName && ask.runThreadId ? `${ask.runThreadName} (${ask.runThreadId})` : ask.runThreadName ?? ask.runThreadId);
  add("Command", shell?.command ?? ask.target?.command ?? communication?.detail, "code");
  add("Directory", shell?.cwd);
  for (const destination of shell?.destinations ?? []) add("Destination", destination);
  for (const { context, namespace } of ask.clusterTargets ?? []) {
    add("Context", context); add("Namespace", namespace);
  }
  add("Commit", ask.target?.commit, "code");
  const merge = ask.target?.merge;
  if (merge) {
    add("Repository", merge.repository);
    add("Target branch", merge.targetBranch);
    add("Source branch", merge.sourceBranch);
    add("Pull request", merge.pullRequest, "link");
  }
  add("Change", ask.change);
  add("Undo", ask.undo);
  add("Tool", communication?.tool);
  add("To", ask.draft?.to ?? communication?.target);
  add("Draft", ask.draft?.body ?? communication?.body);
  if (ask.scopeChange) {
    add("Scope", ask.scopeChange.widenings.join("\n"));
    add("Scope reason", ask.scopeChange.reason);
    add("Project", ask.scopeChange.projectRoot);
    add("Push remote", ask.scopeChange.pushRemote);
  }
  if (effect?.type === "close-early") {
    add("Reason for closing early", effect.draft.reason);
    for (const item of effect.draft.unsettled) add("Unsettled waypoint", `${item.title}: ${item.reason}`);
  }
  if (effect?.type === "close-early" || effect?.type === "conclude") {
    for (const pr of effect.draft.pullRequests ?? []) add("Pull request", pr.url, "link");
  }
  return {
    ...(plan && { plan: { version: plan.version, goal: clean(plan.goal), doneWhen: clean(plan.doneWhen), checks: clean(plan.reviewLoad),
      waypoints: plan.waypoints.map(({ title, doneWhen: detail, owner, check }) => ({
        title: clean(title), detail: detail === null ? detail : clean(detail), owner: owner === null ? owner : clean(owner), check: check === undefined ? check : clean(check),
      })),
      party: plan.party.map(({ classId, purpose }) => ({ classId: clean(classId), purpose: clean(purpose) })) } }),
    ...(details.length && { details }),
  };
}

export function describeRavenAsk(ravenId: string, ask: Ask, handle: number) {
  const details = ravenAskDetails(ask), kind = ravenAskLabel(ask.kind);
  const deadline = ask.proceedAt === null ? [] : [`Answer before ${new Date(ask.proceedAt).toLocaleString("en", { dateStyle: "medium", timeStyle: "long" })}.`];
  return [`${ravenId}.${handle} ${kind}: ${ask.question}`, ...deadline, JSON.stringify(details),
    ...ask.options.map(option => `  ${option.id}: ${option.label}${option.detail ? ` — ${option.detail}` : ""}`)].join("\n");
}
