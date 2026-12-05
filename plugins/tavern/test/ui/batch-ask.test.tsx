import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AskView } from "../../src/core/ask.ts";
import { BatchAskSteps } from "../../src/ui/batch-ask.tsx";
import { renderToStaticMarkup } from "./fixture-markup.ts";

vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useId: () => "test", useRef: (current: unknown) => ({ current }), useEffect: () => {},
  useState: (initial: () => unknown) => [initial(), vi.fn()],
}));

const questions = ["Forge", "Notes", "Alerts", "Models"].map(header => ({ header, question: `Choose ${header}`,
  options: [{ label: "Keep", detail: "No change" }, { label: "Change", detail: "Try a different choice" }], recommendation: 1 }));
const ask = { id: "fixture", version: 1, questions } as AskView & { questions: typeof questions };
type Element = ReactElement<{ children?: ReactNode; onClick?: () => void; onChange?: (event: unknown) => void;
  onKeyDown?: (event: unknown) => void; disabled?: boolean; checked?: boolean }>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Element["props"]>(node)) return [];
  return [node, ...elements(node.props.children)];
}

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key) });
});
afterEach(() => vi.unstubAllGlobals());

it("steps forward and back, restores a local draft, and submits one reviewed batch", () => {
  const submit = vi.fn(), collapse = vi.fn();
  const render = () => BatchAskSteps({ ask, submit, collapse, blocked: false });
  const click = (value: string) => {
    const button = elements(render()).find(node => node.type === "button" && node.props.children === value)!;
    expect(button.props.disabled).not.toBe(true);
    button.props.onClick!();
  };
  const inputs = () => elements(render()).filter(node => node.type === "input");
  const press = (key: string) => render().props.onKeyDown!({ key, target: { closest: () => null }, nativeEvent: {},
    preventDefault: vi.fn(), stopPropagation: vi.fn() });
  expect(renderToStaticMarkup(render())).toContain("Question 1 of 4");
  expect(inputs()[0].props.checked).toBe(true);
  press("2");
  press("Enter");
  expect(renderToStaticMarkup(render())).toContain("Question 2 of 4");
  inputs()[2].props.onChange!({});
  click("Back");
  expect(inputs()[1].props.checked).toBe(true);
  click("Next");
  expect(inputs()[2].props.checked).toBe(true);
  click("Next");
  inputs()[3].props.onChange!({});
  expect(elements(render()).find(node => node.type === "button" && node.props.children === "Next")?.props.disabled).toBe(true);
  elements(render()).find(node => node.type === "textarea")?.props.onChange?.({ currentTarget: { value: "Two\nlines" } });
  click("Next");
  click("Review answers");
  expect(renderToStaticMarkup(render())).toContain("Review 4 answers");
  expect(renderToStaticMarkup(render())).toContain("Skipped");
  expect(submit).not.toHaveBeenCalled();
  click("Submit all");
  expect(submit).toHaveBeenCalledExactlyOnceWith({ action: "batch", answers: [
    { action: "option", option: 2 }, { action: "skip" }, { action: "words", text: "Two\nlines" }, { action: "option", option: 1 },
  ] });
});

it("uses saved Slack choices in review unless the person changes them on the Tavern card", () => {
  const props = { ask: { ...ask, slackAnswers: [{ action: "skip" as const }] }, submit: vi.fn(), collapse: vi.fn(), blocked: false };
  const render = () => BatchAskSteps(props);
  expect(elements(render()).filter(node => node.type === "input")[2].props.checked).toBe(true);
  expect(renderToStaticMarkup(render())).toContain("From Slack");
  elements(render()).filter(node => node.type === "input")[1].props.onChange!({});
  expect(elements(render()).filter(node => node.type === "input")[1].props.checked).toBe(true);
});
