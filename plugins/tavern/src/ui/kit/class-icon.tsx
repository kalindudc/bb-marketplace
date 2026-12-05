import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { CLASS_ICON, PATHS, type ClassName } from "../../core/marks.ts";

type Mark = "needs" | "needs-held" | "blocked" | "blocked-held" | "paused" | "former" | "done";
const badges = {
  needs: { color: "needs", path: "M17.5 11.5 23 17 17.5 22.5 12 17Z" },
  blocked: { color: "blocked", path: "M17.5 11.5 23 22H12Z" },
  paused: { color: "former", path: "M13.5 12.5H16.5V22H13.5ZM19 12.5H22V22H19Z" },
  done: { color: "done", path: "m12 17.5 2-2 2.6 2.6 4.6-6.2 2.2 1.6-6.6 9Z" },
} as const;

export function ClassIcon({ job, size = 18, className, mark }: {
  job: ClassName; size?: 16 | 18 | 20; className?: string; mark?: Mark;
}) {
  const { icon, color } = CLASS_ICON[job];
  const state = mark === "needs-held" ? "needs" : mark === "blocked-held" ? "blocked" : mark;
  const badge = state && state !== "former" ? badges[state] : undefined;
  return <svg className={`tv-class-icon tv-class-${color} ${className ?? ""}`}
    width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={1.9} strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true">
    <g className={mark === "former" ? "tv-class-former" : undefined} transform={badge ? "translate(-1.5 -1.3) scale(.86)" : undefined}>
      {mark === "former" ? <path d={PATHS.keeper[0].d} />
        : PATHS[icon].map((path, i) => <path key={i} {...path} />)}
    </g>
    {badge && <path className={`tv-class-${badge.color}`} d={badge.path} fill="currentColor"
      stroke="var(--sidebar, var(--background))" strokeWidth={2.25} strokeLinejoin="round" paintOrder="stroke fill" />}
  </svg>;
}

/** A class icon on a square tile, the mock's chip treatment: the theme's foreground as the tile, its background as the ink. */
export function ClassTile({ job, size = 16 }: { job: ClassName; size?: 16 | 18 | 20 }) {
  return <span className="tv-tile" aria-hidden="true"><ClassIcon job={job} size={size} /></span>;
}

export function rowIcon(job: ClassName, mark?: Mark) {
  return `tavern-row-${job}${mark ? `-${mark}` : ""}`;
}

export function registerClassIcons(app: PluginAppBuilder) {
  for (const job of Object.keys(CLASS_ICON) as ClassName[]) {
    app.experimental_icons.register({ name: rowIcon(job), component: ({ className }) =>
      <ClassIcon job={job} size={16} className={className} /> });
    if (job !== "keeper" && job !== "home-keeper") continue;
    for (const mark of ["needs", "needs-held", "blocked", "blocked-held", "paused", "former", "done"] as const) {
      app.experimental_icons.register({ name: rowIcon(job, mark), component: ({ className }) =>
        <ClassIcon job={job} mark={mark} size={16} className={className} /> });
    }
  }
}
