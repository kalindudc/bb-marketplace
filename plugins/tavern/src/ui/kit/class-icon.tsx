import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { CLASS_ICON, ENAMEL, type ClassName, type EnamelName } from "../../core/marks.ts";
import { IconFlare, SheenBand } from "./heraldry.tsx";
import type { IconChange } from "./icon-motion.ts";

type Mark = "needs" | "needs-held" | "blocked" | "blocked-held" | "paused" | "former" | "done";
const badges = {
  needs: { color: "needs", path: "M17.5 11.5 23 17 17.5 22.5 12 17Z" },
  blocked: { color: "blocked", path: "M17.5 11.5 23 22H12Z" },
  paused: { color: "former", path: "M13.5 12.5H16.5V22H13.5ZM19 12.5H22V22H19Z" },
  done: { color: "done", path: "m12 17.5 2-2 2.6 2.6 4.6-6.2 2.2 1.6-6.6 9Z" },
} as const;

type Style = { size?: number; className?: string; mark?: Mark; flat?: boolean; change?: IconChange };

export function EnamelIcon({ icon, size = 20, className, mark, flat, change }: { icon: EnamelName } & Style) {
  const { shape, cutout, light, color, detail, fitting, accent } = ENAMEL[icon];
  const silhouette = shape + (cutout ?? "");
  const state = mark === "needs-held" ? "needs" : mark === "blocked-held" ? "blocked" : mark;
  const badge = state && state !== "former" ? badges[state] : undefined;
  const former = mark === "former";
  const glazed = !flat && !former && size >= 20;
  return <svg className={`tv-class-icon tv-enamel-${color}${className ? ` ${className}` : ""}`}
    data-icon={icon} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <g transform={badge ? "translate(-1.5 -1.3) scale(.86)" : undefined}>
      {!former && <path className="tv-enamel-fill" d={silhouette} fillRule="evenodd" />}
      {glazed && <path d={silhouette} fillRule="evenodd" fill="url(#tv-enamel-glaze)" />}
      {glazed && <SheenBand clip={icon} />}
      {light && !former && <path className="tv-enamel-light" d={light} />}
      {!flat && !former && <>
        {detail && <path className="tv-enamel-detail" d={detail} />}
        {fitting && <path className="tv-enamel-line" d={fitting} />}
        {accent && <path className={accent.line ? "tv-enamel-line" : "tv-enamel-accent"} d={accent.d} />}
      </>}
      <path className={former ? "tv-enamel-former" : "tv-enamel-rim"} d={former ? silhouette : shape} />
      {change && <IconFlare shape={shape} change={change} />}
    </g>
    {badge && <path className={`tv-enamel-badge tv-class-${badge.color}`} d={badge.path} fill="currentColor"
      stroke="var(--tv-icon-surface, var(--sidebar, var(--background)))" strokeWidth={2.25} strokeLinejoin="round" paintOrder="stroke fill" />}
  </svg>;
}

export function ClassIcon({ job, ...style }: { job: ClassName } & Style) {
  return <EnamelIcon icon={CLASS_ICON[job].icon} {...style} />;
}

export function rowIcon(job: ClassName, mark?: Mark) {
  return `tavern-row-${job}${mark ? `-${mark}` : ""}`;
}

export function registerClassIcons(app: PluginAppBuilder) {
  for (const job of Object.keys(CLASS_ICON) as ClassName[]) {
    app.experimental_icons.register({ name: rowIcon(job), component: ({ className }) =>
      <ClassIcon job={job} size={16} className={className} flat /> });
    if (job !== "keeper" && job !== "home-keeper") continue;
    for (const mark of ["needs", "needs-held", "blocked", "blocked-held", "paused", "former", "done"] as const) {
      app.experimental_icons.register({ name: rowIcon(job, mark), component: ({ className }) =>
        <ClassIcon job={job} mark={mark} size={16} className={className} flat /> });
    }
  }
}
