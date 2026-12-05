import { replayInvocation, type HeldMatch } from "../../core/held-acts.ts";
import { productionDetails } from "../../core/matcher.ts";
import { GRANT_MS } from "../../store/grants.ts";
import type { HeldAct } from "../../store/held-acts.ts";

export const exact = ({ match }: Pick<HeldAct, "match">) => match.shell?.source ?? (match.act.type === "tool"
  ? `${match.act.toolName} ${JSON.stringify(match.act.input)}` : match.act.source);

export function exactDecision(match: HeldMatch, approved: boolean) {
  const { cwd } = replayInvocation(match);
  const command = exact({ match });
  const width = Array.from(command.matchAll(/`+/g)).reduce((max, [run]) => Math.max(max, run.length + 1), 1);
  const fence = "`".repeat(width);
  const shown = command.includes("\n") ? `\n${"`".repeat(Math.max(3, width))}\n${command}\n${"`".repeat(Math.max(3, width))}\n`
    : command.startsWith("`") || command.endsWith("`") ? `${fence} ${command} ${fence}` : `${fence}${command}${fence}`;
  return approved ? `Approved once: ${shown} (in ${cwd}).\nRepeat the original call exactly once, as written.`
    : `Declined: ${shown} (in ${cwd}). Leave this call stopped.`;
}

export function actCardDetails(row: HeldAct) {
  const production = row.match.kind === "production";
  const details = production && productionDetails(row.match);
  return {
    ...(production && { production: { ...(details && { scope: details.scope }), minutes: GRANT_MS / 60_000 } }),
    ...(details && { summary: details.summary }),
    ...(row.review && { review: row.review }),
    ...(row.refusal && { refusal: { reason: row.refusal, receiptKey: `act:${row.id}` } }),
    kind: row.match.kind, target: row.match.target, command: exact(row), cwd: row.match.act.cwd,
    check: row.check, actor: row.actor, canReply: row.match.effects.some(({ kind }) => kind === "production"),
    state: row.state, expiresAt: row.expiresAt, ...(row.rollback && { rollback: row.rollback }),
  };
}

export type CardAnswer = "approve" | "decline";

export function cardAnswer(text: string): CardAnswer | undefined {
  const word = text.trim().toLowerCase().replace(/[.!]$/, "");
  if (["yes", "approve", "run it"].includes(word)) return "approve";
  if (["no", "decline"].includes(word)) return "decline";
}
