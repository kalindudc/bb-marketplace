import { forgeChange } from "./forge-events.ts";
import { renderForgeRecipe, type ForgeAdapter } from "./forges.ts";

export type Review = { forge: string; url: string; comment?: string } | { forge: "github"; host: string; thread: string };

export function ownReview(argv: readonly string[], adapters: readonly ForgeAdapter[]): Review | undefined {
  const adapter = adapters.find(a => a.program === argv[0] && a.enabled && !a.invalid);
  if (!adapter || adapter.classify(argv.slice(1))?.kind !== "send") return;
  for (const { capability, argv: template } of adapter.recipes) {
    if (!["reply", "resolve", "rereview"].includes(capability) || template.length !== argv.length) continue;
    const fields: Record<string, string> = {};
    let valid = true;
    for (const [i, word] of template.entries()) {
      const slots = ["change", "host", "repository", "repositoryUrl", "number", "project", "thread", "comment", "reviewer", "body"];
      const names: string[] = [];
      const source = word.split(/(\{\w+\})/g).map(part => {
        const name = part.slice(1, -1);
        if (part.startsWith("{") && slots.includes(name)) { names.push(name); return "(.*?)"; }
        return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }).join("");
      const captured = new RegExp(`^${source}$`, "s").exec(argv[i]);
      if (!captured) { valid = false; break; }
      for (const [j, name] of names.entries()) {
        if (fields[name] !== undefined && fields[name] !== captured[j + 1]) valid = false;
        fields[name] = captured[j + 1];
      }
    }
    if (!valid) continue;
    if (adapter.kind === "github" && capability === "resolve") {
      if (/^[\w.+=:-]+$/.test(fields.thread) && /^[\w.:-]+$/.test(fields.host)) {
        return { forge: "github", host: fields.host, thread: fields.thread };
      }
      continue;
    }
    try {
      const { host, number, repositoryUrl, repository, project, thread, comment, reviewer, body } = fields;
      const change = fields.change ?? `${repositoryUrl ?? `https://${host}/${repository ?? decodeURIComponent(project)}`}${adapter.refs.path}${number}`;
      const url = forgeChange(change, adapter.refs.path).change;
      const rendered = renderForgeRecipe(adapter, capability, { change, thread: thread && adapter.kind === "gitlab"
        ? decodeURIComponent(thread) : thread, comment, reviewer, body });
      if (rendered.every((part, i) => part === argv[i])) return { forge: adapter.id, url, ...(adapter.kind === "github" && comment && { comment }) };
    } catch { /* An ambiguous or malformed target remains held. */ }
  }
}
