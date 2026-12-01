import type { Ask, Member } from "../shared/schema";
import { shellGrantSchema, type ShellGrant } from "../shared/shell-grant";
import type { KeeperStore } from "./keeper/store";
import { isLiveKeeper, isLiveMember, isOpenQuest } from "./liveness";

type EndState = Exclude<ShellGrant["state"], "issued">;

export function shellGrantRunner(store: KeeperStore, member: Member | null, questId: string, keeperId: string): member is Member {
  return member?.threadId === keeperId ? isLiveKeeper(store, member) && isOpenQuest(store.get("quests", questId)) :
    isLiveMember(store, member) && member.keeperThreadId === keeperId && member.boardQuestId === questId;
}

export function issueShellGrant(store: KeeperStore, ask: Ask, scope: ShellGrant["scope"], by: ShellGrant["by"], at: number, expiresAt?: number) {
  const effect = ask.effect;
  const held = effect?.type === "communication-hold" && effect.hold.act === "send" && typeof effect.hold.sendApproval === "object" ? effect.hold : undefined;
  const shell = held && typeof held.sendApproval === "object" ? held.sendApproval.shell : undefined;
  const target = effect?.type === "grant-shell-act" ? effect.target : shell;
  const threadId = effect?.type === "grant-shell-act" ? effect.memberThreadId : held?.threadId;
  if (!target || !threadId || !ask.boardQuestId) throw new Error("A shell grant needs an active quest and its exact target.");
  if ((target.act === "send" || held) && (target.act !== "send" || ask.kind !== "sends-as-you" || scope !== "once"))
    throw new Error("A send grant must be for one exact command, once.");
  const member = store.get("members", threadId), quest = store.get("quests", ask.boardQuestId);
  if (!isOpenQuest(quest) || quest.phase === "held" || quest.keeperThreadId !== ask.keeperThreadId || !shellGrantRunner(store, member, quest.id, ask.keeperThreadId))
    throw new Error("The thread is no longer available for this shell grant.");
  if (effect?.type === "grant-shell-act" && effect.heldEventId) {
    const hold = store.get("scopeActObservations", effect.heldEventId);
    if (!hold?.preflight || hold.resolvedAt !== undefined || hold.threadId !== member.threadId || hold.boardQuestId !== quest.id || hold.keeperThreadId !== ask.keeperThreadId)
      throw new Error("The held shell act is no longer open.");
  }
  if (store.get("shellGrants", ask.id)) throw new Error("This ask already issued a shell grant.");
  if (store.issuedShellGrants("memberThreadId", member.threadId).length >= 100) throw new Error("Revoke an open shell grant before granting another.");
  const grant = shellGrantSchema.parse({ id: ask.id, memberThreadId: member.threadId, keeperThreadId: ask.keeperThreadId, boardQuestId: quest.id, target, scope, state: "issued", by, issuedAt: at, changedAt: at, expiresAt });
  store.put("shellGrants", grant.id, grant);
  store.event(at, ask.keeperThreadId, quest.id, "grant.issued", `Granted ${grant.target.act} ${scope === "once" ? "once" : "for this quest"}.`, { grantId: grant.id, memberThreadId: member.threadId, act: grant.target.act, scope }, by === "user" ? { kind: "user" } : { kind: "agent", threadId: ask.keeperThreadId });
  return grant;
}

export function settleShellGrant(store: KeeperStore, id: string, to: EndState, at: number, why: string) {
  return store.atomic(() => {
    const grant = store.get("shellGrants", id);
    if (!grant || grant.state !== "issued" || to === "used" && grant.scope !== "once") return;
    store.put("shellGrants", id, { ...grant, state: to, changedAt: at });
    store.event(at, grant.keeperThreadId, grant.boardQuestId, `grant.${to}`, why, { grantId: id, memberThreadId: grant.memberThreadId, act: grant.target.act }, to === "revoked" ? { kind: "user" } : { kind: "tavern" });
  });
}
