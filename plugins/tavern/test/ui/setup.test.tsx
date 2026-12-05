import { expect, it, vi } from "vitest";
import { SetupNoticeBody } from "../../src/ui/setup.tsx";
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
    expect(labels(tree)).toEqual(["Set up with an agent", "Import a settings file", "Not now"]);
    expect(labels(render(state, true))).toEqual(labels(tree));
    expect(tree.some(el => el.props.children === "Tavern is using its defaults")).toBe(true);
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
