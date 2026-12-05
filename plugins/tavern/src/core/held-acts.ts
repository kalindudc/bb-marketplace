import type { ToolInput } from "./act.ts";
import type { QuestId } from "./ids.ts";
import type { HeldKind, MatchResult } from "./matcher.ts";

export type HeldMatch = Exclude<MatchResult, { kind: "none" }> & { kind: HeldKind };
export type HeldState = "waiting" | "approved" | "declined" | "escalated" | "used" | "expired";
export type Approver = QuestId | "user";
export type ReplayInvocation = { toolName: string; input: ToolInput; cwd: string };

export function replayInvocation({ act }: HeldMatch): ReplayInvocation {
  return act.type === "tool" ? { toolName: act.toolName, input: act.input, cwd: act.cwd }
    : { toolName: "bash", input: { command: act.source }, cwd: act.invocationCwd };
}

export const HELD_KINDS = ["send", "production", "merge", "credential"] as const;
export const DEFAULT_ALWAYS_ASK = "production, credential";
export const alwaysAskKinds = (value: string) => value.split(",").map((part) => part.trim()).filter(Boolean);

export function isHeld(match: MatchResult): match is HeldMatch {
  return (HELD_KINDS as readonly string[]).includes(match.kind);
}

export function approverFor(
  match: HeldMatch, alwaysAsk: string, nextKeeper: QuestId | undefined,
): Approver {
  const kinds = alwaysAskKinds(alwaysAsk);
  return !nextKeeper || match.effects.some(({ kind }) => kind === "production" || kinds.includes(kind))
    ? "user" : nextKeeper;
}
