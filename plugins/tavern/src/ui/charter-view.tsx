import { experimental_useSidebarThreads } from "@get-bb/plugin-sdk/app";
import type { CharterPreview } from "../core/ask.ts";

export function CharterWatches({ paths, projects, links, className }: Pick<CharterPreview, "paths" | "projects" | "links"> & { className?: string }) {
  const directory = experimental_useSidebarThreads().projects;
  const names = new Map(directory.map(({ id, name }) => [id, name]));
  return <ul className={className}>
    {links.map((link, i) => <li key={`link:${i}`}><a href={link} target="_blank" rel="noreferrer">{link}</a></li>)}
    {paths.map((path, i) => <li key={`path:${i}`}><code>{path}</code></li>)}
    {projects.map((id, i) => <li key={`project:${i}`}>{names.get(id) ?? "Project unavailable"}</li>)}
  </ul>;
}

export function NoProbes() {
  return <p>No probes: the Keeper checks on a schedule (each check is a model turn).</p>;
}
