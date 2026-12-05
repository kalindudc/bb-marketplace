import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SurfaceStanding } from "../../src/core/surfaces-rpc.ts";
import { HomeNotice, ResetHomeNotice } from "../../src/ui/page/home-notice.tsx";
import { readViewValue, useViewScroll, useViewValue, writeViewValue } from "../../src/ui/view-state.ts";

const test = vi.hoisted(() => ({ scope: "", cleanups: [] as (() => void)[] }));
vi.mock("@get-bb/plugin-sdk/app", () => ({ experimental_usePluginId: () => "tavern" }));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useContext: () => test.scope,
  useRef: (initial: unknown) => ({ current: initial }),
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()],
  useEffect: (effect: () => unknown) => effect(),
  useLayoutEffect: (effect: () => (() => void) | undefined) => { const clean = effect(); if (clean) test.cleanups.push(clean); },
}));

beforeEach(() => {
  for (const kind of ["sessionStorage", "localStorage"]) {
    const data = new Map<string, string>();
    vi.stubGlobal(kind, { getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key) });
  }
});
afterEach(() => {
  for (const clean of test.cleanups.splice(0)) clean();
  vi.unstubAllGlobals();
});

it("restores folds separately for each page and respects a direct opening", () => {
  test.scope = "tavern:view:room";
  const [closed, toggleDone] = useViewValue<boolean>("done-today", false);
  expect(closed).toBe(false);
  toggleDone(true);
  const [restored] = useViewValue<boolean>("done-today", false);
  expect(restored).toBe(true);
  const [forced] = useViewValue<boolean>("done-today", false, true);
  expect(forced).toBe(false);
  test.scope = "tavern:view:qst_other";
  expect(useViewValue<boolean>("done-today", false)[0]).toBe(false);
});

it("restores scroll when late content makes the saved position available", () => {
  const scope = "tavern:view:qst_sample";
  writeViewValue(scope, "scroll", 240);
  let resize!: () => void;
  vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { resize = run; } observe() {} disconnect() {} });
  let available = 60;
  let top = 0;
  const node = { firstElementChild: {}, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    get scrollTop() { return top; }, set scrollTop(value: number) { top = Math.min(value, available); } };
  const onScroll = useViewScroll({ current: node as unknown as HTMLElement }, scope, true, false);
  expect(top).toBe(60);
  onScroll(top);
  expect(readViewValue(scope, "scroll", 0)).toBe(240);
  available = 300;
  resize();
  expect(top).toBe(240);
  onScroll(100);
  expect(readViewValue(scope, "scroll", 0)).toBe(100);
  useViewScroll({ current: node as unknown as HTMLElement }, scope, true, true);
  expect(top).toBe(0);
});

it("remembers a dismissal on remount, resets in Settings, and shows the next unavailable episode", () => {
  function button(node: ReactNode, name: string): ReactElement<{ onClick(): void }> | undefined {
    if (Array.isArray(node)) return node.map(child => button(child, name)).find(Boolean);
    if (!isValidElement<{ children?: ReactNode; onClick(): void }>(node)) return;
    return node.type === "button" && node.props.children === name ? node : button(node.props.children, name);
  }
  const click = (node: ReactNode, label: string) => {
    const control = button(node, label);
    expect(control).toBeDefined();
    control!.props.onClick();
  };
  expect(HomeNotice({})).not.toBeNull();
  click(HomeNotice({}), "Dismiss");
  expect(HomeNotice({})).toBeNull();
  click(ResetHomeNotice(), "Show the Home Keeper warning again");
  expect(HomeNotice({})).not.toBeNull();
  click(HomeNotice({}), "Dismiss");
  const home = { keeperFailed: false, keeper: { threadId: "thr_fixture" } } as SurfaceStanding;
  expect(HomeNotice({ home })).toBeNull();
  expect(ResetHomeNotice()).toBeNull();
  expect(HomeNotice({ home: { ...home, keeperFailed: true, liveness: "Archived" } })).not.toBeNull();
});
