import { isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThreadContext } from "../../src/core/thread-rpc.ts";
import type { QuestView } from "../../src/core/surfaces-rpc.ts";
import { WorkingThreads } from "../../src/ui/kit/live-motion.ts";
import { QuestSegmentLabel } from "../../src/ui/thread/quest-segment.tsx";
import { expectPlainWords } from "../fixtures/plain-words.ts";
import { questTab } from "../../src/ui/thread/quest-tab.tsx";

const test = vi.hoisted(() => ({ query: vi.fn(), scope: "", id: 0, focus: vi.fn(), selected: true, fetching: false,
  cue: vi.fn(), effects: [] as (() => unknown)[], component: "", refIndex: 0, renderScope: "tab",
  refs: new Map<string, { key: string | null; values: { current: unknown }[] }>() }));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_useRpcQuery: test.query, experimental_usePluginId: () => "tavern",
  experimental_useRpcMutation: () => ({}), useBbNavigate: () => ({}), useRpc: () => ({}),
  experimental_useSidebarThreads: () => ({ threads: [] }),
  experimental_usePanelTabs: () => ({ open: true, selectedKey: test.selected ? "quest" : "info", tabs: [
    { key: "quest", detail: { kind: "plugin", pluginId: "tavern", tab: { id: "quest", context: { kind: "thread" } } } },
  ] }),
}));
vi.mock("../../src/ui/thread/provenance.tsx", async original => ({
  ...await original<typeof import("../../src/ui/thread/provenance.tsx")>(),
  Decision: () => <button type="button">Answer ask</button>,
}));
vi.mock("../../src/ui/surface-clock.ts", () => ({ useMinute: () => 180_000 }));
vi.mock("../../src/ui/kit/motion.ts", async original => ({
  ...await original<typeof import("../../src/ui/kit/motion.ts")>(), motion: { cue: test.cue, stop: vi.fn() },
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(), useId: () => `fixture-${++test.id}`,
  useState: (value: unknown) => [typeof value === "function" ? value() : value, vi.fn()],
  useContext: (context: unknown) => context === WorkingThreads ? new Set() : test.scope,
  useRef: (current: unknown) => {
    const refs = test.refs.get(test.component);
    return refs ? refs.values[test.refIndex++] ??= { current } : { current };
  },
  useMemo: (create: () => unknown) => create(), useEffect() {},
  useLayoutEffect: (effect: () => unknown) => test.effects.push(effect),
}));

const context: ThreadContext = {
  kind: "quest", openAsks: 0, keeperActive: false, questWidget: "row", rowHidden: false, title: "Field report",
  questId: "qst_fixture", name: "Field report", shortName: "field-report", keeper: { name: "Wren", threadId: "thr_fixture" },
  job: "keeper", state: "On track", reason: "No open steps", paused: false, steps: [], homeCount: 0, workerStep: null, former: false,
  failure: null, holderName: "Wren", takeover: null,
};
it("keeps the dropped standing separate from finished work", () => {
  const nodes = render(<QuestSegmentLabel context={{ ...context, state: "Dropped", paused: true }} askCount={0} />);
  const text = nodes.map(node => node.text).join(" ");
  expect(text).toContain("Dropped");
  expect(text).not.toContain("paused");
  expectPlainWords([text]);
});

const step = (status: QuestView["steps"][number]["status"]) => ({ id: status, text: `Step ${status}`, parent: null, status, evidence: [] });
const criterion = { id: "sample", text: "Check the readings" };
const view = {
  standing: { quest: { kind: "quest", mandate: "Prepare a field report", questId: context.questId }, keeper: context.keeper },
  spend: { usd: 7.25, cap: 10, held: false, line: "Spend: $7.25 of $10 cap" },
  plan: { rules: [{ id: "rule", text: "Use the **north** trail for thr_fixture." }], notes: [], doneWhen: [criterion], deliverables: [] },
  progress: { doneWhen: [{ ...criterion, backing: { kind: "verdict", id: "check", commit: "a".repeat(40),
    checker: "Juniper", family: "gpt", sameFamily: false } }], workers: [], steps: [] },
  steps: [step("verified"), step("done"), step("doing"), step("blocked")],
  workCounts: [{ state: "draft", count: 1 }, { state: "deployed", count: 1 }],
  workSummary: { openPrs: 1, mergedPrs: 1, deploys: 1 }, prsNeedKeeper: 1, ledgerCount: 0, asks: [],
};

interface Props {
  children?: ReactNode; id?: string; className?: string; value?: string | number; max?: number; onClick?: () => void; role?: string;
  ref?: { current: unknown }; "data-motion-bit"?: string;
  "aria-label"?: string; "aria-controls"?: string; "aria-expanded"?: boolean;
}
interface Node { tag: string; props: Props; text: string; children: Node[] }
const render = (element: ReactNode): Node[] => {
  if (Array.isArray(element)) return element.flatMap(render);
  if (typeof element === "number" || typeof element === "string") return [{ tag: "text", text: String(element), props: {}, children: [] }];
  if (!isValidElement<Props>(element)) return [];
  if (typeof element.type === "function") {
    const before = test.component;
    const name = element.type.name;
    test.component = `${test.renderScope}:${name}`;
    test.refIndex = 0;
    if ((name === "Trail" || name === "QuestOutcome") && test.refs.get(test.component)?.key !== element.key)
      test.refs.set(test.component, { key: element.key, values: [] });
    const child = (element.type as (props: Props) => ReactNode)(element.props);
    const nodes = render(child);
    test.component = before;
    return nodes;
  }
  if (typeof element.type === "object" && "$$typeof" in element.type && !Array.isArray(element.type)) {
    const previous = test.scope;
    if (typeof element.props.value === "string") test.scope = element.props.value;
    const children = render(element.props.children);
    test.scope = previous;
    return children;
  }
  const children = render(element.props.children);
  if (element.props.ref) element.props.ref.current = {
    children: children.map(child => ({ getAttribute: () => child.props["data-motion-bit"] })), contains: () => false,
  };
  return typeof element.type === "string"
    ? [{ tag: element.type, props: element.props, text: children.map(child => child.text).join(""), children }] : children;
};
function paint(node: ReactNode, renderScope: string) {
  test.renderScope = renderScope;
  const tree = render(node);
  for (const effect of test.effects.splice(0)) effect();
  return tree;
}
function ledger(data: typeof view & { outcome?: QuestView["outcome"] } = view, questId = context.questId, decisions: object[] = []) {
  test.id = 0;
  test.query.mockImplementation(({ method }) => ({ isFetching: method === "quest.view" && test.fetching, data: ({
    "thread.quest": { ...context, questId }, "quest.view": data,
    "notes.list": { notes: [] }, "pause.status": { stopping: [] },
    "thread.decisions": decisions,
  } as Record<string, unknown>)[method] }));
  return paint(<questTab.component threadId="thr_fixture" environment={null} />, "tab");
}
const all = (nodes: Node[]): Node[] => nodes.flatMap(node => [node, ...all(node.children)]);
const button = (nodes: Node[], label: string) => all(nodes).find(node => node.tag === "button" && (node.props["aria-label"] ?? node.text) === label);
const summary = (nodes: Node[]) => all(nodes).find(node => node.props["aria-label"] === "Quest summary")!;

beforeEach(() => {
  test.refs.clear();
  test.cue.mockClear();
  test.selected = true;
  test.fetching = false;
  const data = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
  vi.stubGlobal("document", { getElementById: () => ({ focus: test.focus, scrollIntoView: vi.fn() }) });
});
afterEach(() => vi.unstubAllGlobals());

it("keeps the Quest tab actions alongside its title rather than below the identity", () => {
  const row = all(ledger()).find(node => node.props.className === "tv-title-row");
  expect(row?.children.some(node => node.tag === "h1" && node.text === "Field report")).toBe(true);
  expect(button(row?.children ?? [], "Pause quest")?.text).toBe("Pause");
  expect(all(row?.children ?? []).some(node => node.tag === "a" && node.text === "Open quest")).toBe(true);
});

it("reads the standing and linked ledger counts as text for assistive technology", () => {
  const tree = ledger();
  expect(all(tree).some(node => node.tag === "h1" && node.text === "Field report")).toBe(true);
  expect(all(tree).some(node => node.tag === "h2" && node.text === "Ledger")).toBe(true);
  const names = all(summary(tree).children).filter(node => node.tag === "button").map(node => node.props["aria-label"] ?? node.text);
  expect(names).toEqual(["Spend: $7.25 of $10 cap", "Done when: 1 of 1 met", "Steps: 1 verified, 1 claimed, 2 to do",
    "Work: 1 open PR, 1 merged, 1 deploy"]);
  expect(all(tree).filter(node => node.tag === "text" && node.text === "No open asks")).toHaveLength(1);
  expect(all(tree).some(node => node.tag === "h2" && node.text.startsWith("Open asks"))).toBe(false);
  expect(all(tree).find(node => node.tag === "meter")?.props).toMatchObject({ value: 7.25, max: 10 });
  for (const target of all(summary(tree).children).filter(node => node.tag === "button")) {
    expect(target.props["aria-controls"]).toBeTruthy();
    expect(all(tree).some(node => node.props.id === target.props["aria-controls"])).toBe(true);
  }
});

it("groups absent sections without hiding the actual quest goal or reporting a known zero as unknown", () => {
  const tree = ledger({ ...view, spend: { usd: 0, cap: 0, held: false, line: "Spend: $0 (no cap)" },
    plan: { rules: [], notes: [], doneWhen: [], deliverables: [] }, steps: [], workCounts: [],
    workSummary: { openPrs: 0, mergedPrs: 0, deploys: 0 }, prsNeedKeeper: 0 });
  expect(all(tree).filter(node => node.tag === "h3").map(node => node.text)).toEqual(["Spend", "Plan and progress", "Nothing else recorded yet"]);
  expect(button(tree, "Spend: $0 (no cap)")).toBeDefined();
  expect(all(tree).some(node => node.tag === "meter")).toBe(false);
  expect(button(tree, "Done when: 0 of 0 met")?.props["aria-controls"]).toBe(button(tree, "Work: 0 open PRs, 0 merged, 0 deploys")?.props["aria-controls"]);
  button(tree, "Steps: 0 verified, 0 claimed, 0 to do")?.props.onClick?.();
  expect(ledger({ ...view, steps: [] })[0].text).toContain("Prepare a field report");
});

it("counts open, held and settings decisions together without counting answered asks", () => {
  const tree = ledger(view, context.questId, [
    { kind: "ask", item: { id: "pending", status: "open" } },
    { kind: "ask", item: { id: "held", status: "open", exact: {} } },
    { kind: "settings", item: { id: "setting" } },
    { kind: "ask", item: { id: "old", status: "answered" } },
  ]);
  const chip = button(tree, "Open asks: 3");
  expect(chip?.props["aria-controls"]).toBeDefined();
  expect(all(tree).some(node => node.props.id === chip?.props["aria-controls"])).toBe(true);
  test.focus.mockClear();
  chip?.props.onClick?.();
  expect(test.focus).toHaveBeenCalledOnce();
  expect(all(tree).filter(node => node.tag === "button" && node.text === "Answer ask")).toHaveLength(3);
});

it("opens and focuses a summary destination, remembering that fold on the same quest only", () => {
  const chip = "Done when: 1 of 1 met";
  const tree = ledger();
  expect(button(tree, chip)?.props["aria-expanded"]).toBe(false);
  button(tree, chip)?.props.onClick?.();
  expect(test.focus).toHaveBeenCalled();
  expect(button(ledger(), chip)?.props["aria-expanded"]).toBe(true);
  expect(button(ledger(view, "qst_different"), chip)?.props["aria-expanded"]).toBe(false);
  button(ledger(), "Done when, 1")?.props.onClick?.();
  expect(button(ledger(), chip)?.props["aria-expanded"]).toBe(false);
  button(ledger(), "Rules, 1")?.props.onClick?.();
  expect(ledger()[0].text).toContain("Use the north trail for a thread.");
  expect(ledger()[0].text).not.toContain("thr_fixture");
});

it("plays a settled verification and close once in the visible full tab, never on the miniature trail", () => {
  const waiting = { ...view, steps: [{ ...view.steps[0], status: "doing" as const }] };
  const verified = { ...view, steps: [view.steps[0]] };
  const closed = { ...verified, outcome: { kind: "closed" as const, at: 1, summary: "Report ready", decidedBy: null, notDone: null, note: false, criteria: [] } };
  const tiny = (steps: typeof view.steps) => paint(<QuestSegmentLabel context={{ ...context, steps }} askCount={0} />, "segment");
  button(ledger(waiting), "Steps: 0 verified, 0 claimed, 1 to do")?.props.onClick?.();
  ledger(waiting);
  tiny(waiting.steps);
  test.fetching = true;
  ledger(verified);
  tiny(verified.steps);
  expect(test.cue).not.toHaveBeenCalled();
  test.fetching = false;
  ledger(verified);
  ledger(verified);
  ledger(closed);
  ledger(closed);
  expect(test.cue.mock.calls.map(([surface, node, kind]) => [surface, !!node, kind])).toEqual([
    ["thread:thr_fixture", true, "verified"], ["thread:thr_fixture", true, "close"],
  ]);
  test.cue.mockClear();
  ledger(waiting);
  test.selected = false;
  ledger(waiting);
  ledger(closed);
  test.selected = true;
  ledger(closed);
  expect(test.cue).not.toHaveBeenCalled();
});
