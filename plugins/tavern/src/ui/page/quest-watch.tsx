import type { ReactNode } from "react";
import { activeHold, glowVars } from "../kit";
import { hasApprovedUserSteps, readyUserStep } from "../kit/quest-map-layout";
import { Ago, characterName, plural, type Registry } from "./common";
import { PageGlyph, type PageGlyphName } from "./glyphs";
import { phaseWord } from "./model";
import type { BriefProps } from "./quest-brief";
import { QuestJump, type OpenQuestTarget } from "./quest-progress";
import type { QuestTone } from "./quest-record";

type Facts = BriefProps["facts"];
type Mark = { name: PageGlyphName; tone: QuestTone };

function Signal({ mark, run, children, title, preview = false, stuck = false }: { mark: Mark; run?: () => void; children: ReactNode; title?: string; preview?: boolean; stuck?: boolean }) {
  const content = <><PageGlyph name={mark.name} className="tv-qmark" /><span>{children}</span></>;
  return run
    ? <button type="button" className="lnk-btn act tv-qsignal" data-tone={mark.tone} data-stuck={stuck || undefined} data-preview={preview || undefined} title={title} onClick={run}>{content}</button>
    : <span className="tv-qsignal" data-tone={mark.tone} data-stuck={stuck || undefined}>{content}</span>;
}

export function QuestWatch({ detail, facts, registry, keeperName, keeperBusy, onOpen, onSection, reviewHeld, spendHeld, guardCount, canWork, needsOpen }: BriefProps & {
  registry: Registry; keeperName: string; keeperBusy: boolean; reviewHeld: boolean; spendHeld: boolean; guardCount: number; canWork: boolean; needsOpen: boolean;
}) {
  const { quest } = detail;
  const { ask, activeMember: working } = facts;
  const covered = new Set(facts.asks.flatMap(item => [item.id, ...item.holds]));
  const yourSteps = canWork && hasApprovedUserSteps(quest) ? quest.waypoints.filter(step => readyUserStep(step, facts.byId) && !covered.has(step.id) && (!step.askId || !covered.has(step.askId))) : [];
  const hold = activeHold(quest);
  const separateHold = hold && !facts.asks.some(a => a.releaseHoldId === hold.id || a.effect?.type === "release-hold" && a.effect.holdId === hold.id);
  const handBacks = facts.attention.items.filter(item => item.kind === "hand-back").length;
  const rules = facts.attention.items.filter(item => item.kind === "rule").length;
  const trouble = facts.active.filter(m => m.state === "failed" || m.strikes > 0);
  const review = facts.oldest ?? facts.ready[0];
  return <section className="tv-qwatch glow" style={glowVars(`quest-watch:${quest.id}`)} aria-label="Quest brief">
    {ask && <Signal mark={{ name: "you", tone: "you" }} run={() => onOpen("ask", ask.id)} title={ask.question} preview={!needsOpen}>
      {needsOpen ? <>{plural(facts.asks.length, "open ask")}, <span className="tv-qage">oldest <Ago at={ask.createdAt} /></span></> :
        <><span data-content>{ask.question}</span>{facts.asks.length > 1 && <> · {facts.asks.length - 1} more</>}</>}
    </Signal>}
    {yourSteps[0] && <Signal mark={{ name: "you", tone: "you" }} run={() => onOpen("waypoint", yourSteps[0]!.id)}>{plural(yourSteps.length, "step")} ready for you</Signal>}
    {handBacks > 0 && <Signal mark={{ name: "told", tone: "you" }} run={() => onSection("needs")}>{plural(handBacks, "hand-back")}</Signal>}
    {rules > 0 && <Signal mark={{ name: "rule", tone: "you" }} run={() => onSection("needs")}>{plural(rules, "rule to confirm", "rules to confirm")}</Signal>}
    {separateHold && <Signal mark={{ name: "shield", tone: "warn" }} run={() => onSection("needs")}>Checker handoff on hold</Signal>}
    {spendHeld && <Signal mark={{ name: "gate", tone: "warn" }} run={() => onSection("needs")}>Spend budget reached</Signal>}
    {guardCount > 0 && <Signal mark={{ name: "shield", tone: "bad" }} stuck run={() => onSection("manage")}>{plural(guardCount, "recorded guard problem")}</Signal>}
    {reviewHeld && <Signal mark={{ name: "shield", tone: "warn" }} run={() => onSection("review")}>Reviews waiting for you: limit reached</Signal>}
    {!ask && !yourSteps.length && !handBacks && !rules && !separateHold && !spendHeld && !guardCount && !reviewHeld && <Signal mark={{ name: "done", tone: "good" }}>Nothing needs you.</Signal>}
    {facts.blocked[0] && <Signal mark={{ name: "fail", tone: "bad" }} stuck run={() => onOpen("waypoint", facts.blocked[0]!.id)}>{plural(facts.blocked.length, "blocked or rejected waypoint")}</Signal>}
    {review && <Signal mark={{ name: "shield", tone: "warn" }} run={() => onOpen("waypoint", review.id)}>{plural(facts.ready.length, "waypoint")} awaiting review</Signal>}
    {working ? <Signal mark={{ name: "work", tone: "good" }} run={() => onSection("party")}>{characterName(registry, working)} working{facts.working.length > 1 && ` · ${facts.working.length - 1} more`}</Signal>
      : <Signal mark={{ name: "party", tone: "info" }}>No members working{keeperBusy && ` · ${keeperName} busy`}</Signal>}
    {trouble.length > 0 && <Signal mark={{ name: "stale", tone: "bad" }} stuck run={() => onSection("party")}>{plural(trouble.length, "active member")} with a failure or stale strike</Signal>}
    <QuestUpdates facts={facts} onOpen={onOpen} onSection={onSection} />
  </section>;
}

export function QuestUpdates({ facts, onOpen, onSection }: Pick<BriefProps, "facts" | "onOpen" | "onSection">) {
  const { newReplies, reply, newDecisions, decision } = facts;
  const change = facts.change?.phaseChange;
  return <>
    {newReplies > 0 && <Signal mark={{ name: "report", tone: "info" }} run={() => reply ? onOpen("summary", reply.id) : onSection("answers")} title={reply?.title} preview={!!reply}>
      {reply ? <>Latest answer: <span data-content>{reply.title}</span>{newReplies > 1 && ` (${newReplies} unseen)`}</> : plural(newReplies, "unseen answer")}
    </Signal>}
    {newDecisions > 0 && <Signal mark={{ name: "told", tone: "info" }} run={() => decision ? onOpen("decision", decision.id) : onSection("decisions")}>{plural(newDecisions, "unseen decision")}</Signal>}
    {change && <Signal mark={{ name: "phase", tone: "info" }} run={() => onSection("history")}>Phase changed: {phaseWord(change.from)} to {phaseWord(change.to)}</Signal>}
  </>;
}

export function QuestProof({ facts, onOpen }: { facts: Facts; onOpen: OpenQuestTarget }) {
  const { oldest, proof, entryProof } = facts;
  const newer = entryProof && (proof?.lastProofAt === undefined || entryProof.lastProofAt! > proof.lastProofAt);
  if (!oldest && !proof && !newer) return null;
  return <div className="tv-qproof">
    {oldest && <QuestJump kind="waypoint" id={oldest.id} onOpen={onOpen} mark={{ name: "wait", tone: "warn" }} title={oldest.title}>Oldest submission: {oldest.title} <span className="tv-qage">(<Ago at={oldest.reviewWaitingSince!} />)</span></QuestJump>}
    {proof && <QuestJump kind="waypoint" id={proof.id} onOpen={onOpen} mark={{ name: "done", tone: "good" }} title={proof.title}>Latest proof on a finished step: {proof.title} <span className="tv-qage">(<Ago at={proof.lastProofAt!} />)</span></QuestJump>}
    {newer && <QuestJump kind="waypoint" id={entryProof.id} onOpen={onOpen} mark={{ name: "report", tone: "info" }} title={entryProof.title}>Newer proof, step still open: {entryProof.title} <span className="tv-qage">(<Ago at={entryProof.lastProofAt!} />)</span></QuestJump>}
  </div>;
}
