import * as charts from "../../src/ui/page/insight-parts.tsx";
import { afterEach, expect, it, vi } from "vitest";
import type { InsightView } from "../../src/core/insights.ts";
import { InsightsPage } from "../../src/ui/page/insights.tsx";
import { OpenTimeChart, AttentionChart, SpendChart } from "../../src/ui/page/insight-parts.tsx";
import { assertPlainWords, renderToStaticMarkup } from "./fixture-markup.ts";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@get-bb/plugin-sdk/app", () => ({ experimental_useRpcQuery: rpc, experimental_usePluginId: () => "tavern", useBbNavigate: () => ({}) }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useContext: () => "tavern:view:insights",
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()],
  useRef: () => ({ current: null }), useLayoutEffect: vi.fn(), useEffect: vi.fn(), useId: () => "fixture" }));
afterEach(() => { vi.unstubAllGlobals(); rpc.mockReset(); });

const empty: InsightView = { from: 1, to: 99, collectingSince: null };

it("remembers the selected range and tab on remount and renders honest empty states", () => {
  const saved = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { setItem: (key: string, val: string) => saved.set(key, val), getItem: (key: string) => saved.get(key) });
  rpc.mockReturnValue({ data: empty });
  const render = () => InsightsPage();
  const click = (button: "7d" | "30d" | "90d" | "overview" | "spend" | "activity") => {
    const actions = render().props.children[0].props.children[0].props.children[1].props.children;
    const group = actions[Object.hasOwn({ overview: 1, spend: 1, activity: 1 }, button) ? 0 : 1];
    group.type(group.props).props.children.find((el: { key: string }) => el.key === button).props.onClick();
  };
  const first = render();
  const html = renderToStaticMarkup(first);
  expect(html).toMatch(/Overview.*Spend.*Activity/);
  expect(html).toContain("Tavern has not recorded any activity yet.");
  click("90d");
  click("activity");
  rpc.mockReturnValue({ data: { ...empty, collectingSince: 20, activity: { next: null, rows: [] } } });
  const activity = render();
  expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ input: { range: "90d", tab: "activity", offset: 0 } }));
  expect(renderToStaticMarkup(activity)).toContain("No automatic actions were recorded in this range.");
  assertPlainWords(activity);
});

it("folds unmeasured spend rows behind one clear explanation without removing quest links", () => {
  vi.stubGlobal("sessionStorage", { getItem: () => "spend", setItem: vi.fn() });
  const rows: NonNullable<InsightView["spend"]>["quests"]["rows"] =
    [{ questId: "qst_north", name: "North watch", usd: null, cap: null }];
  rpc.mockReturnValue({ data: { ...empty, collectingSince: 20, spend: { days: [], jobs: [], models: [], partial: false,
    quests: { next: null, rows } } } });
  const html = renderToStaticMarkup(<InsightsPage />);
  expect(html).toMatch(/<details.*<summary[^>]*>.*Spend by quest.*<\/summary>/s);
  expect(html).not.toMatch(/<details[^>]* open/);
  expect(html).toContain("No spend or caps recorded for these quests.");
  expect(html).toContain("North watch");
  rows[0] = { ...rows[0], usd: 7.19 };
  expect(renderToStaticMarkup(<InsightsPage />)).not.toMatch(/<details/);
});

it("puts long Activity text behind the existing readable preview without losing its contents", () => {
  vi.stubGlobal("sessionStorage", { getItem: () => "activity", setItem: vi.fn() });
  rpc.mockReturnValue({ data: { ...empty, collectingSince: 20, activity: { next: null, rows: [
    { key: "history:1", at: 20, label: "Update delivered", title: "North watch", questId: "qst_north",
      text: "The station's nightly readings are ready. Everything is in the handoff." },
  ] } } });
  const view = <InsightsPage />;
  const html = renderToStaticMarkup(view);
  expect(html).toContain("tv-goal-clamped");
  expect(html).toContain("Everything is in the handoff.");
  assertPlainWords(view);
});

it("gives every figure a plain-words accessible chart name and keeps the exact values in titles", () => {
  const time = <OpenTimeChart time={{ working: 1, waiting: 2, held: 3, paused: 4 }} />;
  const attention = <AttentionChart weeks={[{ week: "2026-12-01", opened: 4, card: 1, slack: 2, thread: 3, other: 0 }]} />;
  const spend = <SpendChart days={[{ day: "2026-12-01", usd: 2 }, { day: "2026-12-02", usd: 4 }]} />;
  const figures = [time, attention, spend];
  const names = [/Recorded quest open time: .*Waiting on you: 20%/, /Asks and answers by week: 4 opened, 6 answered/,
    /Recorded spend by day: .* across 2 days/];
  for (const [index, name] of names.entries()) {
    const html = renderToStaticMarkup(figures[index]);
    expect(html).toMatch(/role="img" aria-label="[^"]+"/);
    expect(html).toMatch(name);
    expect(html).not.toMatch(/<svg[^>]*><title>/);
    expect(html).toMatch(/<rect[^>]*><title>/);
    assertPlainWords(figures[index]);
  }
});

it("reserves room for the widest measured axis label regardless of label order", () => {
  expect(charts.chartInset(["$100,000.00", "$0.00"], text => text === "$0.00" ? 27.2 : 65.2)).toBe(78);
  expect(charts.chartInset(["0", "4"], text => text === "0" ? 8.2 : 7.1)).toBe(21);
});

it("puts one or two days of spend in plain words and saves the plot for comparisons", () => {
  const days = [{ day: "2026-12-01", usd: 7.19 }, { day: "2026-12-03", usd: 1.23 }, { day: "2026-12-04", usd: 2.34 }];
  const render = (count: number) => renderToStaticMarkup(<SpendChart days={days.slice(0, count)} />);
  expect(render(1)).toMatch(/<p[^>]*>[^<]*7\.19 on /);
  expect(render(2)).toMatch(/<p[^>]*>[^<]*7\.19 on [^<]*1\.23 on /);
  expect(render(2)).toMatch(/<text[^>]*>\$7\.19<\/text>/);
  expect(render(2).match(/<rect/g)).toHaveLength(2);
  expect(render(3)).not.toMatch(/<p[^>]*>[^<]*7\.19 on /);
  expect(render(3)).not.toMatch(/<polyline|<circle/);
  expect(render(3).match(/<rect/g)).toHaveLength(3);
});

it("summarizes a single active attention week, not the empty weeks around it", () => {
  const empty = { opened: 0, card: 0, slack: 0, thread: 0, other: 0 };
  const weeks = [{ ...empty, week: "2026-12-07" }, { ...empty, week: "2026-12-14", opened: 1, card: 2 }, { ...empty, week: "2026-12-21" }];
  const html = renderToStaticMarkup(<AttentionChart weeks={weeks} />);
  expect(html).toMatch(/<p[^>]*>Week of [^<]*: 1 opened, 2 answered<\/p>/);
});

it("keeps durations compact and the same in KPIs and ideas", async () => {
  const { compactDuration } = await import("../../src/core/insights.ts");
  expect(compactDuration(144 * 60_000)).toBe("2 h 24 min");
  expect(compactDuration(45 * 60_000)).toBe("45 min");
  expect(compactDuration(2 * 60 * 60_000)).toBe("2 h");
  expect(compactDuration((3 * 1440 + 4 * 60) * 60_000)).toBe("3 d 4 h");
  expect(compactDuration(30_000)).toBe("Under a minute");
  expect(compactDuration(null)).toBe("Not recorded");
});
