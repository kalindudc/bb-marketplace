import { JOBS } from "./jobs.ts";
import type { Standing } from "./standing.ts";

export const CLASS_ICON = {
  "home-keeper": { icon: "home-keeper", label: "Home Keeper", color: "ink" },
  keeper: { icon: "keeper", label: "Keeper", color: "ink" },
  smith: { icon: "smith", label: JOBS.smith.label, color: "ink" },
  ranger: { icon: "ranger", label: JOBS.ranger.label, color: "teal" },
  warden: { icon: "warden", label: JOBS.warden.label, color: "plum" },
  wanderer: { icon: "wanderer", label: JOBS.wanderer.label, color: "teal" },
} as const;
export type ClassName = keyof typeof CLASS_ICON;

export const CONCEPT_ICONS = [
  "tavern", "board-quest", "standing", "ask", "ledger", "report", "verified", "rejected", "rule", "decided", "journal", "raven",
] as const;

export const PATHS: Record<ClassName | typeof CONCEPT_ICONS[number],
  readonly { d: string; fill?: string; fillRule?: "evenodd"; stroke?: string }[]> = {
  ask: [{"d": "M3.5 3h17v14h-8.5l-4.5 4v-4h-4ZM9.75 7.75V6.25h4.5V9.5L12 11v1.25M12 14.25v.01"}],
  "board-quest": [{"d": "M5.5 6.875h13v14h-13ZM12 3.125v6.5M9.5 3.125h5M8.5 13.375h7M8.5 16.875h4.5"}],
  decided: [{"d": "M12 21.5V2.5M12 4.5h6.5l2.5 2.75-2.5 2.75H12M12 12.5H5.5L3 15.25 5.5 18H12"}],
  "home-keeper": [{"d": "M4.5 3.5h15v6c0 5-3.1 9.3-7.5 11.2C7.6 18.8 4.5 14.5 4.5 9.5ZM8 11.42 8 14.08 12 10.58 16 14.08 16 11.42 12 7.92Z", "fill": "currentColor", "fillRule": "evenodd", "stroke": "none"}, {"d": "M4.5 3.5h15v6c0 5-3.1 9.3-7.5 11.2C7.6 18.8 4.5 14.5 4.5 9.5Z"}],
  journal: [{"d": "M3.5 5.5 5.5 7.5 9 4M12.5 6h8M3.5 11.5 5.5 13.5 9 10M12.5 12h8M4 16h4v4H4ZM12.5 18h8"}],
  keeper: [{"d": "M4.5 3.5h15v6c0 5-3.1 9.3-7.5 11.2C7.6 18.8 4.5 14.5 4.5 9.5Z", "fill": "currentColor"}],
  ledger: [{"d": "M5 3h14v18H5ZM8.5 3v18M11.5 8h4.5M11.5 12h4.5M11.5 16h4.5"}],
  ranger: [{"d": "M5 21.5V2.5M5 3.5h14l-3.5 5 3.5 5H5"}],
  raven: [{"d": "M5 15L2 21l7-3h3l4-4V9l3-2-3-1-2-3h-3L9 5v4l-4 6Zm4 0 3-3m0-6h.01M16 9h6v6h-6m1-5 2 2 2-2M9 18v3m4-4v4m-6 0h8"}],
  rejected: [{"d": "M12 2.5 21.5 12 12 21.5 2.5 12ZM9.25 9.25l5.5 5.5M14.75 9.25l-5.5 5.5"}],
  report: [{"d": "M5.5 2.5h9l4 4v15h-13ZM14.5 2.5v4h4M8.5 11h7M8.5 14.5h7M8.5 18h4"}],
  rule: [{"d": "M9 4h6l-1 6 3 3H7l3-3ZM12 13v7"}],
  smith: [{"d": "M5 3.5h2V7h4V3.5h2V7h4V3.5h2v5l-2.5 2.5V18h2.5v3H5v-3h2.5v-7L5 8.5Z"}],
  standing: [{"d": "M19.5 12.5a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4"}],
  tavern: [{"d": "M3.25 3.25v8.5M3.25 5.25h17.5M3.25 10.25l5-5M8.75 5.25v3.5M17.75 5.25v3.5"}, {"d": "M5.75 8.75h15v12h-15Z"}, {"d": "M10.75 11.75h5v3c0 1.6-1 2.7-2.5 3.3-1.5-.6-2.5-1.7-2.5-3.3Z", "fill": "currentColor", "stroke": "none"}],
  verified: [{"d": "M12 2.5 21.5 12 12 21.5 2.5 12ZM8 12.25l2.75 2.75L16 9.75"}],
  wanderer: [{"d": "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM7 12c1.7-2.3 3.3-2.3 5 0s3.3 2.3 5 0"}],
  warden: [{"d": "M12 2.5 21.5 12 12 21.5 2.5 12ZM12 9.25 14.75 12 12 14.75 9.25 12Z"}],
};

export const STATE_MARK = {
  "Needs you": { glyph: "◆", color: "attention" },
  Blocked: { glyph: "▲", color: "destructive-text" },
  Paused: { glyph: "‖", color: "muted-foreground" },
  "On track": { glyph: "●", color: "success" },
  Done: { glyph: "✓", color: "success" },
  Idle: { glyph: "○", color: "muted-foreground" },
  "Keeper archived": { glyph: "□", color: "muted-foreground" },
} as const satisfies Record<Standing["state"], { glyph: string; color: string }>;

export function age(at: number, now: number, compact = false): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (!minutes) return "just now";
  if (minutes < 60) return `${minutes}${compact ? "m" : " min"}`;
  if (minutes < 1_440) return `${Math.floor(minutes / 60)}${compact ? "h" : " hr"}`;
  return `${Math.floor(minutes / 1_440)}${compact ? "d" : " d"}`;
}

export function standingLabel(standing: Pick<Standing, "state" | "paused" | "openAsks">, oldest: number | null, now: number) {
  const { state, paused, openAsks } = standing;
  return [
    state,
    paused && state !== "Paused" && state !== "Done" ? "paused" : "",
    openAsks > 0 ? `${openAsks} ${openAsks === 1 ? "ask" : "asks"}` : "",
    oldest !== null ? `oldest ${age(oldest, now)}` : "",
  ].filter(Boolean).join(", ");
}
