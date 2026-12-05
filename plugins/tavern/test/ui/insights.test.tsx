import { afterEach, expect, it, vi } from "vitest";
import type { InsightView } from "../../src/core/insights.ts";
import { InsightsPage } from "../../src/ui/page/insights.tsx";
import { OpenTimeChart, AttentionChart, SpendChart } from "../../src/ui/page/insight-parts.tsx";
import { assertPlainWords, renderToStaticMarkup } from "./fixture-markup.ts";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@get-bb/plugin-sdk/app", () => ({ experimental_useRpcQuery: rpc, experimental_usePluginId: () => "tavern", useBbNavigate: () => ({}) }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useContext: () => "tavern:view:insights",
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()] }));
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

it("gives every figure a plain-words accessible chart name and keeps the exact values in titles", () => {
  const time = <OpenTimeChart time={{ working: 1, waiting: 2, held: 3, paused: 4 }} />;
  const attention = <AttentionChart weeks={[{ week: "2026-12-01", opened: 4, card: 1, slack: 2, thread: 3, other: 0 }]} />;
  const spend = <SpendChart days={[{ day: "2026-12-01", usd: 2 }, { day: "2026-12-02", usd: 4 }]} />;
  const figures = [time, attention, spend];
  for (const [index, name] of ["Recorded quest open time", "Asks and answers by week", "Recorded spend by day"].entries()) {
    const html = renderToStaticMarkup(figures[index]);
    expect(html).toContain(`role="img" aria-label="${name}`);
    expect(html).toContain("<title>");
    assertPlainWords(figures[index]);
  }
});
