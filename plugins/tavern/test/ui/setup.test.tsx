import { expect, it, vi } from "vitest";
import { SetupNoticeBody, SetupProgressBody } from "../../src/ui/setup.tsx";
import type { ReactElement, ReactNode } from "react";

function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const el = node as ReactElement<Record<string, any>>;
  return [el, ...nodes(el.props.children)];
}
const start = vi.fn(), dismiss = vi.fn(), onImport = vi.fn();
const render = (state: Parameters<typeof SetupNoticeBody>[0]["state"], settings = false) =>
  nodes(SetupNoticeBody({ state, settings, start, dismiss, importHref: "/settings/plugins/tavern#tavern-import", onImport }));
const labels = (tree: ReturnType<typeof render>) => tree.filter(el => el.type === "button" || el.type === "a").map(el => el.props.children);

it("offers the same three actions in Settings and the Common room until setup is done or dismissed", () => {
  for (const state of ["not-started", "in-progress"] as const) {
    const tree = render(state);
    expect(labels(tree)).toEqual([state === "in-progress" ? "Open setup thread" : "Set up with an agent", "Import a settings file", "Not now"]);
    expect(labels(render(state, true))).toEqual(labels(tree));
    expect(tree.some(el => el.props.children === (state === "in-progress" ? "Setup has started" : "Tavern is using its defaults"))).toBe(true);
    expect(tree.find(el => el.type === "a")?.props.href).toBe("/settings/plugins/tavern#tavern-import");
  }
  for (const state of ["done", "not-now"] as const) {
    expect(render(state)).toEqual([]);
    expect(labels(render(state, true))).toEqual(["Set up again"]);
  }
  const tree = render("not-started", true);
  tree.find(el => el.props.children === "Import a settings file")?.props.onClick();
  expect(onImport).toHaveBeenCalledOnce();
});

it("names each setup stage, offers the thread and decision, and presents completed read-back results", () => {
  const progress = { changed: [], checks: null, outcome: null };
  const labels = { reading: "Reading your settings", asking: "Waiting for your answers", preview: "Waiting for your approval",
    applied: "Settings applied", done: "Setup complete" } as const;
  for (const stage of Object.keys(labels) as (keyof typeof labels)[]) {
    const tree = nodes(SetupProgressBody({ progress: { ...progress, stage }, open: start, dismiss,
      children: stage === "preview" ? <span>Apply this card</span> : null }));
    expect(tree.some(el => el.props.children === labels[stage])).toBe(true);
    expect(tree.find(el => el.props.children === "Open setup thread")?.props.onClick).toBe(start);
    expect(tree.some(el => el.props.children === "Dismiss")).toBe(stage === "done");
    if (stage === "preview") expect(tree.some(el => el.props.children === "Apply this card")).toBe(true);
  }
  const checks = { settings: "Matches choices", forges: "Signed in", placement: "Local only" };
  const tree = nodes(SetupProgressBody({ progress: { ...progress, stage: "done", checks }, open: start, dismiss }));
  expect(tree.some(el => el.props.children === "Nothing to change.")).toBe(true);
  for (const result of Object.values(checks)) expect(tree.some(el => el.props.children === result)).toBe(true);
});
