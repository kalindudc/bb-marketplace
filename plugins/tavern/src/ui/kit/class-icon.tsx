import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { CLASS_ICON, PATHS, type ClassName } from "../../core/marks.ts";

type Mark = "needs" | "needs-held" | "blocked" | "blocked-held" | "paused" | "former" | "done";
const PAUSED_PATH = "M16.75 14.5v7M21 14.5v7";

export function ClassIcon({ job, size = 18, className, mark }: {
  job: ClassName; size?: 16 | 18 | 20; className?: string; mark?: Mark;
}) {
  const { icon, color } = CLASS_ICON[job];
  const held = mark === "needs-held" || mark === "blocked-held" || mark === "paused";
  return <svg className={`tv-class-icon tv-class-${color} ${className ?? ""}`}
    width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={1.9} strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true">
    <g className={mark === "former" ? "tv-class-former" : undefined} transform={held ? "scale(.72)" : undefined}>
      {mark === "needs" || mark === "needs-held" ? <path className="tv-class-needs" d="M12 3 21 12 12 21 3 12Z" fill="currentColor" />
        : mark === "blocked" || mark === "blocked-held" ? <path className="tv-class-blocked" d="M12 3 22 20H2Z" fill="currentColor" />
          : mark === "done" ? <path className="tv-class-done" d="m4 12 5 5L20 6" strokeWidth={3} />
            : PATHS[icon].map((path, i) => <path key={i} {...path} />)}
    </g>
    {held && <path className="tv-class-former" d={PAUSED_PATH} strokeWidth={2.3} />}
  </svg>;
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
