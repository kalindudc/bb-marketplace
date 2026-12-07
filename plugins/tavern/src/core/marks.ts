import { JOBS } from "./jobs.ts";
import { isEnded, type Standing } from "./standing.ts";

export const CLASS_ICON = {
  "home-keeper": { icon: "home-keeper", label: "Home Keeper", color: "blue" },
  keeper: { icon: "keeper", label: "Keeper", color: "blue" },
  smith: { icon: "smith", label: JOBS.smith.label, color: "iron" },
  ranger: { icon: "ranger", label: JOBS.ranger.label, color: "teal" },
  warden: { icon: "warden", label: JOBS.warden.label, color: "plum" },
  wanderer: { icon: "wanderer", label: JOBS.wanderer.label, color: "violet" },
} as const;
export type ClassName = keyof typeof CLASS_ICON;

export const CONCEPT_ICONS = [
  "tavern", "board-quest", "standing", "ask", "ledger", "report", "verified", "rejected", "rule", "decided", "journal", "raven",
] as const;
export type EnamelName = ClassName | typeof CONCEPT_ICONS[number];
type Tone = typeof CLASS_ICON[ClassName]["color"] | "slate" | "success" | "bad";

type Enamel = {
  shape: string;
  color: Tone;
  cutout?: string;
  light?: string;
  detail?: string;
  fitting?: string;
  accent?: { d: string; line?: true };
};

const shield = "M4.5 3.5h15v6c0 5-3.1 9.3-7.5 11.2C7.6 18.8 4.5 14.5 4.5 9.5Z";
const lozenge = "M12 2.5 21.5 12 12 21.5 2.5 12Z";
const key = "M10.99 9L16.33 14.35L13.36 17.32L12.52 16.47L14 14.99L13.22 14.21L11.74 15.69L10.89 14.84L12.37 13.36L9.5 10.49A2.75 2.75 0 1 1 10.99 9ZM8.45 6.85a1.1 1.1 0 1 0 0 2.2a1.1 1.1 0 1 0 0-2.2Z";
const lantern = "M12 5.1a1.1 1.1 0 1 0 0 2.2a1.1 1.1 0 1 0 0-2.2ZM10.6 7.6H13.4L15.3 9.1H14.6V15.1H15.3V16.6H8.7V15.1H9.4V9.1H8.7Z";
// Each job's charge is cut through its own plate, as the Keeper's key is cut through the shield.
const hammerOverAnvil = "M6.25 8.96L11.01 4.68L12.95 6.84L11.24 8.38L13.48 10.86L12.14 12.07L9.9 9.58L8.19 11.12ZM5.6 13.1H17.8V15H15.3L14.2 16.3V17.6H16V18.9H8V17.6H9.8V16.3L8.7 15H8Z";
const spyglass = "M7 7.65H9.5V7.2H12.2V6.6H14.9V10.4H12.2V9.8H9.5V9.35H7Z";
const eye = "M5.6 12C7.8 8.4 16.2 8.4 18.4 12C16.2 15.6 7.8 15.6 5.6 12ZM12 10.05a1.95 1.95 0 1 0 0 3.9a1.95 1.95 0 1 0 0 -3.9Z";
const compassRose = "M12 4.5L13.34 10.66L19.5 12L13.34 13.34L12 19.5L10.66 13.34L4.5 12L10.66 10.66ZM12 10.85a1.15 1.15 0 1 0 0 2.3a1.15 1.15 0 1 0 0 -2.3Z";

export const ENAMEL: Record<EnamelName, Enamel> = {
  "home-keeper": { shape: shield, color: CLASS_ICON["home-keeper"].color, cutout: lantern, light: "M10.65 10.25H13.35V13.95H10.65Z" },
  keeper: { shape: shield, color: CLASS_ICON.keeper.color, cutout: key },
  smith: { shape: "M6 3.5H18L21.5 20.5H2.5Z", color: CLASS_ICON.smith.color, cutout: hammerOverAnvil },
  ranger: { shape: "M4 2.5h2v1h13l-3.5 5 3.5 5H6v8H4Z", color: CLASS_ICON.ranger.color, cutout: spyglass },
  warden: { shape: lozenge, color: CLASS_ICON.warden.color, cutout: eye },
  wanderer: { shape: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18Z", color: CLASS_ICON.wanderer.color, cutout: compassRose },
  tavern: { shape: "M5.75 8.75h15v12h-15Z", color: "slate",
    fitting: "M3.25 3.25v8.5M3.25 5.25h17.5M3.25 10.25l5-5M8.75 5.25v3.5M17.75 5.25v3.5",
    accent: { d: "M10.75 11.75h5v3c0 1.6-1 2.7-2.5 3.3-1.5-.6-2.5-1.7-2.5-3.3Z" } },
  "board-quest": { shape: "M5.5 6.875h13v14h-13Z", color: "slate", detail: "M8.5 13.375h7M8.5 16.875h4.5",
    accent: { d: "M12 3.125v6.5M9.5 3.125h5", line: true } },
  standing: { shape: "M12 10a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5Z", color: "slate",
    fitting: "M19.5 12.5a7.5 7.5 0 1 1-2.2-5.3", accent: { d: "M19.5 4.5v4h-4", line: true } },
  ask: { shape: "M3.5 3h17v14h-8.5l-4.5 4v-4h-4Z", color: "slate",
    accent: { d: "M9.75 7.75V6.25h4.5V9.5L12 11v1.25M12 14.25v.01", line: true } },
  ledger: { shape: "M5 3h14v18H5Z", color: "slate", detail: "M11.5 8h4.5M11.5 12h4.5M11.5 16h4.5",
    accent: { d: "M5 3h3.5v18H5Z" } },
  report: { shape: "M5.5 2.5h9l4 4v15h-13Z", color: "slate", detail: "M8.5 11h7M8.5 14.5h7M8.5 18h4",
    accent: { d: "M14.5 2.5v4h4", line: true } },
  verified: { shape: lozenge, color: "success", detail: "M8 12.25l2.75 2.75L16 9.75" },
  rejected: { shape: lozenge, color: "bad", detail: "M9.25 9.25l5.5 5.5M14.75 9.25l-5.5 5.5" },
  rule: { shape: "M9 4h6l-1 6 3 3H7l3-3Z", color: "slate", accent: { d: "M12 13v7", line: true } },
  decided: { shape: "M12 4.5h6.5l2.5 2.75-2.5 2.75H12ZM12 12.5H5.5L3 15.25 5.5 18H12Z", color: "slate",
    accent: { d: "M12 21.5V2.5", line: true } },
  journal: { shape: "M4 16h4v4H4Z", color: "slate", fitting: "M12.5 6h8M12.5 12h8M12.5 18h8",
    accent: { d: "M3.5 5.5 5.5 7.5 9 4M3.5 11.5 5.5 13.5 9 10", line: true } },
  raven: { shape: "M5 15L2 21l7-3h3l4-4V9l3-2-3-1-2-3h-3L9 5v4l-4 6Z", color: "slate",
    detail: "M9 15l3-3M12 6h.01", fitting: "M9 18v3M13 17v4M7 21h8", accent: { d: "M16.5 9h5.5v5.5h-5.5Z" } },
};

export const STATE_MARK = {
  "Needs you": { glyph: "◆", color: "attention" },
  Blocked: { glyph: "▲", color: "destructive-text" },
  Paused: { glyph: "‖", color: "muted-foreground" },
  "On track": { glyph: "●", color: "success" },
  Done: { glyph: "✓", color: "success" },
  Dropped: { glyph: "×", color: "muted-foreground" },
  Retired: { glyph: "⚑", color: "muted-foreground" },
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
    paused && state !== "Paused" && !isEnded(state) ? "paused" : "",
    openAsks > 0 ? `${openAsks} ${openAsks === 1 ? "ask" : "asks"}` : "",
    oldest !== null ? `oldest ${age(oldest, now)}` : "",
  ].filter(Boolean).join(", ");
}
